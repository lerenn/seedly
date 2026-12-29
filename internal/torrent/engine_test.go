package torrent

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/anacrolix/generics"
	"github.com/anacrolix/torrent/bencode"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/anacrolix/torrent/storage"
	"github.com/lerenn/seedly/internal/db"
)

func testTorrent(t *testing.T, webseed bool) (*Engine, int64, []byte, []byte) {
	t.Helper()
	dir := t.TempDir()
	database, err := db.Open(filepath.Join(dir, "seedly.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	owner, err := database.CreateUser(t.Context(), "owner", "x", db.RoleUser)
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(database, filepath.Join(dir, "meta"), filepath.Join(dir, "data"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(e.Close)

	data := bytes.Repeat([]byte("test data"), 9000)
	path := filepath.Join(dir, "sample.bin")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	private := true
	info := metainfo.Info{PieceLength: 32 << 10, Private: &private}
	if err := info.BuildFromFilePath(path); err != nil {
		t.Fatal(err)
	}
	mi := metainfo.MetaInfo{}
	mi.InfoBytes, err = bencode.Marshal(info)
	if err != nil {
		t.Fatal(err)
	}
	if webseed {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.ServeContent(w, r, "sample.bin", time.Time{}, bytes.NewReader(data))
		}))
		t.Cleanup(srv.Close)
		mi.UrlList = []string{srv.URL + "/sample.bin"}
	}
	var buf bytes.Buffer
	if err := mi.Write(&buf); err != nil {
		t.Fatal(err)
	}
	return e, owner.ID, buf.Bytes(), data
}

func waitForFile(t *testing.T, e *Engine, v *TorrentView, want []byte) {
	t.Helper()
	tt, ok := e.LiveTorrent(v.ID)
	if !ok {
		t.Fatal("missing live torrent")
	}
	select {
	case <-tt.Complete().On():
	case <-time.After(15 * time.Second):
		t.Fatalf("torrent not verified: %v", tt.PieceStateRuns())
	}
	got, err := os.ReadFile(filepath.Join(v.DataPath, v.Name))
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("final file mismatch: %v", err)
	}
}

func TestDeleteAndReadd(t *testing.T) {
	e, owner, meta, data := testTorrent(t, true)
	for i := 0; i < 2; i++ {
		v, err := e.AddFromTorrentFile(t.Context(), owner, meta)
		if err != nil {
			t.Fatal(err)
		}
		waitForFile(t, e, v, data)
		if err := e.Delete(t.Context(), v.ID, true); err != nil {
			t.Fatal(err)
		}
	}
}

func TestReaddRechecksRetainedPartFile(t *testing.T) {
	e, owner, meta, data := testTorrent(t, false)
	v, err := e.AddFromTorrentFile(t.Context(), owner, meta)
	if err != nil {
		t.Fatal(err)
	}
	if err := e.Delete(t.Context(), v.ID, false); err != nil {
		t.Fatal(err)
	}
	// Model a fully received file left behind before verification finished.
	if err := os.WriteFile(filepath.Join(v.DataPath, v.Name+".part"), data, 0600); err != nil {
		t.Fatal(err)
	}
	mi, err := metainfo.Load(bytes.NewReader(meta))
	if err != nil {
		t.Fatal(err)
	}
	pc, err := storage.NewBoltPieceCompletion(v.DataPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := pc.Set(metainfo.PieceKey{InfoHash: mi.HashInfoBytes(), Index: 0}, generics.Some(false)); err != nil {
		t.Fatal(err)
	}
	if err := pc.Close(); err != nil {
		t.Fatal(err)
	}
	again, err := e.AddFromTorrentFile(t.Context(), owner, meta)
	if err != nil {
		t.Fatal(err)
	}
	waitForFile(t, e, again, data)
}

func TestResumeRejectsUnverifiedData(t *testing.T) {
	e, owner, meta, data := testTorrent(t, false)
	ctx := t.Context()
	v, err := e.AddFromTorrentFile(ctx, owner, meta)
	if err != nil {
		t.Fatal(err)
	}
	if err := e.Pause(ctx, v.ID); err != nil {
		t.Fatal(err)
	}
	// Simulate an old record marked complete solely on the received byte count.
	now := time.Now().UTC()
	if err := e.db.UpdateTorrentStatus(ctx, v.ID, db.StatusPaused, "", &now); err != nil {
		t.Fatal(err)
	}
	data[0] ^= 1
	if err := os.WriteFile(filepath.Join(v.DataPath, v.Name+".part"), data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.Resume(ctx, v.ID); err != nil {
		t.Fatal(err)
	}
	tt, _ := e.LiveTorrent(v.ID)
	if err := tt.VerifyDataContext(ctx); err != nil {
		t.Fatal(err)
	}
	got, err := e.Get(ctx, v.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Stats.Complete || got.Status != db.StatusDownloading || got.Stats.BytesCompleted != int64(len(data)-(32<<10)) {
		t.Fatalf("expected only the two valid pieces to be retained: %+v", got)
	}
	if err := e.Pause(ctx, v.ID); err != nil {
		t.Fatal(err)
	}
	paused, err := e.Get(ctx, v.ID)
	if err != nil {
		t.Fatal(err)
	}
	if paused.CompletedAt != nil || paused.Stats.Complete {
		t.Fatal("stale completion after pause")
	}
}

// A webseed bypasses tracker discovery. Exercise a private torrent with a
// long announce interval to catch reuse of the dropped torrent's session.
func TestReaddAnnouncesToTracker(t *testing.T) {
	events := make(chan string, 16)
	tracker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		events <- r.URL.Query().Get("event")
		w.Write([]byte("d8:intervali3600e5:peers0:e"))
	}))
	t.Cleanup(tracker.Close)
	e, owner, meta, _ := testTorrent(t, false)
	mi, err := metainfo.Load(bytes.NewReader(meta))
	if err != nil {
		t.Fatal(err)
	}
	mi.Announce = tracker.URL + "/announce"
	var buf bytes.Buffer
	if err := mi.Write(&buf); err != nil {
		t.Fatal(err)
	}
	expect := func(want string) {
		t.Helper()
		select {
		case got := <-events:
			if got != want {
				t.Fatalf("tracker event %q, want %q", got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("no %q tracker event", want)
		}
	}
	ctx := t.Context()
	v, err := e.AddFromTorrentFile(ctx, owner, buf.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	expect("started")
	if err := e.Delete(ctx, v.ID, true); err != nil {
		t.Fatal(err)
	}
	expect("stopped")
	if _, err := e.AddFromTorrentFile(ctx, owner, buf.Bytes()); err != nil {
		t.Fatal(err)
	}
	expect("started")
}

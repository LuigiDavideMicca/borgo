package api

import (
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/storage"

	"tasks/env"
)

// the photos of the media page: kept in a storage.Store - a directory here,
// a bucket when BORGO_STORAGE=s3 says so - and shown by /_image at the sizes
// images.ts allows. Every photo of this store is for everyone to see, so
// Allow lets every key through and Shared lets a cdn keep them
var mediaStore = mustStore()

var media = &borgo.Uploads{Store: mediaStore, Types: []string{"image/png", "image/jpeg", "image/webp", "image/gif"}}

// BORGO_STORAGE says where, when it is set, and a setting half made refuses
// the boot rather than fall back to the disk; unset, a folder of UPLOADS_DIR
func mustStore() storage.Store {
	if os.Getenv("BORGO_STORAGE") == "" {
		return storage.Disk{Dir: filepath.Join(env.Must().UPLOADS_DIR, "media")}
	}
	s, err := storage.FromEnv()
	if err != nil {
		log.Fatal(err)
	}
	return s
}

// the newest photos first; a demo keeps them in memory
var (
	photosMu sync.Mutex
	photos   []MediaPhoto
)

const keptPhotos = 12

type MediaForm struct {
	Photo borgo.File `json:"photo"`
}

type MediaPhoto struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

func init() {
	borgo.ServeImagesFrom(mediaStore, borgo.ImageAccess{
		Allow:  func(*http.Request, string) bool { return true },
		Shared: func(string) bool { return true },
	})
	borgo.Handle("POST /api/media", borgo.Authed(UploadPhoto))
	borgo.Handle("GET /api/media", ListPhotos)
}

func UploadPhoto(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.BindMultipart[MediaForm](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	stored, err := media.Save(form.Photo)
	switch {
	case errors.Is(err, borgo.ErrNoUpload):
		http.Error(w, "a photo is required", http.StatusBadRequest)
		return
	case errors.Is(err, borgo.ErrUploadType):
		borgo.BindError(w, err)
		return
	case err != nil:
		log.Printf("storing a photo: %v", err)
		http.Error(w, "storage failed", http.StatusInternalServerError)
		return
	}
	photo := MediaPhoto{Key: stored.Key, Name: stored.Name}
	photosMu.Lock()
	photos = append([]MediaPhoto{photo}, photos...)
	var gone []MediaPhoto
	if len(photos) > keptPhotos {
		gone, photos = photos[keptPhotos:], photos[:keptPhotos]
	}
	photosMu.Unlock()
	for _, p := range gone {
		media.Remove(p.Key)
		borgo.RevalidateImage("store:" + p.Key)
	}
	borgo.JSON(w, http.StatusCreated, photo)
}

func ListPhotos(w http.ResponseWriter, r *http.Request) {
	photosMu.Lock()
	list := append([]MediaPhoto{}, photos...)
	photosMu.Unlock()
	borgo.JSON(w, http.StatusOK, list)
}

package storage

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
)

// FromEnv is the store the environment names:
//
//	BORGO_STORAGE=disk  BORGO_STORAGE_DIR=/data/uploads
//	BORGO_STORAGE=s3    BORGO_S3_ENDPOINT, BORGO_S3_BUCKET, BORGO_S3_ACCESS_KEY_ID,
//	                    BORGO_S3_SECRET_ACCESS_KEY, and optionally BORGO_S3_REGION,
//	                    BORGO_S3_PREFIX and BORGO_S3_PATH_STYLE=true
//
// BORGO_STORAGE unset is disk. Settings that are incomplete or malformed are
// an error naming each variable, for the boot to refuse: a bucket half set up
// must not quietly fall back to the disk, nor the other way round. Nothing is
// sent anywhere; (*S3).Check asks the bucket.
func FromEnv() (Store, error) {
	kind := strings.ToLower(strings.TrimSpace(os.Getenv("BORGO_STORAGE")))
	switch kind {
	case "", "disk":
		dir := strings.TrimSpace(os.Getenv("BORGO_STORAGE_DIR"))
		if dir == "" {
			return nil, errors.New("BORGO_STORAGE_DIR: the directory the files are kept in is needed for BORGO_STORAGE=disk")
		}
		return Disk{Dir: dir}, nil
	case "s3":
		var missing []string
		for _, name := range []string{"BORGO_S3_ENDPOINT", "BORGO_S3_BUCKET", "BORGO_S3_ACCESS_KEY_ID", "BORGO_S3_SECRET_ACCESS_KEY"} {
			if strings.TrimSpace(os.Getenv(name)) == "" {
				missing = append(missing, name)
			}
		}
		if len(missing) > 0 {
			return nil, fmt.Errorf("BORGO_STORAGE=s3 needs %s set", strings.Join(missing, ", "))
		}
		pathStyle := false
		if v := strings.TrimSpace(os.Getenv("BORGO_S3_PATH_STYLE")); v != "" {
			b, err := strconv.ParseBool(v)
			if err != nil {
				return nil, fmt.Errorf("BORGO_S3_PATH_STYLE: expected true or false, got %q", v)
			}
			pathStyle = b
		}
		s, err := NewS3(S3Config{
			Endpoint:        os.Getenv("BORGO_S3_ENDPOINT"),
			Bucket:          os.Getenv("BORGO_S3_BUCKET"),
			Region:          os.Getenv("BORGO_S3_REGION"),
			Prefix:          os.Getenv("BORGO_S3_PREFIX"),
			AccessKeyID:     os.Getenv("BORGO_S3_ACCESS_KEY_ID"),
			SecretAccessKey: os.Getenv("BORGO_S3_SECRET_ACCESS_KEY"),
			PathStyle:       pathStyle,
		})
		if err != nil {
			return nil, fmt.Errorf("BORGO_S3_*: %w", err)
		}
		return s, nil
	default:
		return nil, fmt.Errorf(`BORGO_STORAGE: expected "disk" or "s3", got %q`, kind)
	}
}

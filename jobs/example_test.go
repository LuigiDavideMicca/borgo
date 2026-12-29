package jobs_test

import (
	"fmt"
	"os"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// One binary on either database, the choice read from the environment.
func ExampleParseBackend() {
	os.Setenv("JOBS_BACKEND", "sqlite")
	backend, err := jobs.ParseBackend(os.Getenv("JOBS_BACKEND"))
	if err != nil {
		panic(err)
	}
	q := jobs.New(nil)
	q.Backend = backend
	fmt.Println(q.Backend)
	// Output: sqlite
}

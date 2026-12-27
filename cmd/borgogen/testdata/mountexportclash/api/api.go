package api

import "context"

// Pkg is an export of the app's: go.pkg, where the package pkg's exports go.
//
//borgo:export
func Pkg(ctx context.Context) (int, error) { return 1, nil }

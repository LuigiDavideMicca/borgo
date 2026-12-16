module cliententries

go 1.27.5

require github.com/LuigiDavideMicca/borgo v0.30.0

require (
	golang.org/x/image v0.49.0 // indirect
	golang.org/x/mod v0.44.0 // indirect
	golang.org/x/sync v0.25.0 // indirect
	golang.org/x/tools v0.54.0 // indirect
)

replace github.com/LuigiDavideMicca/borgo => ../../..

tool github.com/LuigiDavideMicca/borgo/cmd/borgogen

## The Go binary `borgo build` writes has no debugger information

`borgo build` and `borgo export` link with `-ldflags=-s`: the binary is about a third smaller (examples/tasks: 42.9 MB to 29.3 MB) and links faster. Panics name functions, files and lines as before, and profiles still work. What it no longer carries is the symbol table and the DWARF a debugger such as delve reads; `borgo dev` still builds with both. To keep them in a production build, set `GOFLAGS=-ldflags=`. An app whose `GOFLAGS` already names `-ldflags` builds as it did.

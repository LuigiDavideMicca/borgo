module clientpolish

go 1.27.4

tool github.com/LuigiDavideMicca/borgo/cmd/borgogen

require github.com/LuigiDavideMicca/borgo v0.0.0

// the spec copies the app to examples/tasks/borgo-*/, three levels under the repo
replace github.com/LuigiDavideMicca/borgo => ../../..

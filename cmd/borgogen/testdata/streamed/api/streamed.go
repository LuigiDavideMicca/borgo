package api

import (
	"encoding/json/jsontext"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// The converters encoding/json calls since Go 1.27, each on a value and on a
// pointer receiver. TestStreamedConvertersMatchEncodingJSON holds what is
// generated for them to what json.Marshal writes.
type To struct{ A int }

func (To) MarshalJSONTo(e *jsontext.Encoder) error { return e.WriteToken(jsontext.String("to")) }

type PtrTo struct{ A int }

func (*PtrTo) MarshalJSONTo(e *jsontext.Encoder) error { return e.WriteToken(jsontext.String("to")) }

type Append struct{ A int }

func (Append) AppendText(b []byte) ([]byte, error) { return append(b, "app"...), nil }

type PtrAppend struct{ A int }

func (*PtrAppend) AppendText(b []byte) ([]byte, error) { return append(b, "app"...), nil }

// Mixed says it both ways: text where it stands by value, JSON where it can be addressed.
type Mixed struct{ A int }

func (*Mixed) MarshalJSONTo(e *jsontext.Encoder) error { return e.WriteToken(jsontext.Int(1)) }
func (Mixed) MarshalText() ([]byte, error)             { return []byte("txt"), nil }

// From reads itself.
type From struct{ A int }

func (f *From) UnmarshalJSONFrom(d *jsontext.Decoder) error { f.A = 7; return d.SkipValue() }

type Streamed struct {
	To      To             `json:"to"`
	Ptr     PtrTo          `json:"ptr"`
	Ptrs    []PtrTo        `json:"ptrs"`
	App     Append         `json:"app"`
	PtrApp  PtrAppend      `json:"ptrapp"`
	PtrApps []PtrAppend    `json:"ptrapps"`
	Mixed   Mixed          `json:"mixed"`
	Mixeds  []Mixed        `json:"mixeds"`
	Keyed   map[Append]int `json:"keyed"`
}

type Asked struct {
	F From `json:"f"`
}

//borgo:route GET /streamed
func GetStreamed(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Streamed{})
}

//borgo:route POST /streamed
func PostStreamed(w http.ResponseWriter, r *http.Request) {
	asked, err := borgo.Bind[Asked](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	borgo.JSON(w, http.StatusOK, asked.F.A)
}

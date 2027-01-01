package api

import (
	"context"
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type session struct {
	User string `json:"user"`
}

var (
	ListTasks  = borgo.NewAction("tasks.list")
	DeleteTask = borgo.NewActionOn("tasks.delete")
)

var openAdmin = borgo.NewAction("admin.open")

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	user, ok := borgo.SubjectAs[session](who)
	switch action {
	case ListTasks:
		return ok, nil
	case DeleteTask:
		return ok && user.User == resource, nil
	}
	return false, nil
}

//borgo:permit-each
func PermitEach(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error) {
	return make([]bool, len(resources)), nil
}

//borgo:route GET /api/tasks permit=ListTasks
func listTasks(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, []string{})
}

//borgo:route DELETE /api/tasks/{id} limit=5/1m on=id permit=DeleteTask
func deleteTask(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusNoContent)
}

//borgo:route GET /api/admin
func admin(w http.ResponseWriter, r *http.Request) {
	if !borgo.Can(r, openAdmin) {
		borgo.JSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return
	}
	borgo.JSON(w, http.StatusOK, 1)
}

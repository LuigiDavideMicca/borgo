package api

import (
	"net/http"

	"github.com/LuigiDavideMicca/borgo/v2"
)

// Person is one of the team in the example of the home page.
type Person struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
	Role string `json:"role"`
}

// Team is what components/Team.tsx asks for, on the server.
type Team struct {
	Team []Person `json:"team"`
}

//borgo:route GET /api/team
func GetTeam(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Team{Team: []Person{
		{1, "Ada Ferri", "Design"},
		{2, "Bruno Conti", "Backend"},
		{3, "Carla Neri", "Backend"},
		{4, "Dario Sala", "Support"},
		{5, "Elena Riva", "Product"},
	}})
}

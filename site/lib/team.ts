// The team of the example on the home page. Only a server component reads it,
// so neither this file nor the function below is in anything a browser gets.
export type Person = { id: number; name: string; role: string };

const TEAM: Person[] = [
  { id: 1, name: "Ada Ferri", role: "Design" },
  { id: 2, name: "Bruno Conti", role: "Backend" },
  { id: 3, name: "Carla Neri", role: "Backend" },
  { id: 4, name: "Dario Sala", role: "Support" },
  { id: 5, name: "Elena Riva", role: "Product" },
];

export const readTeam = async (): Promise<Person[]> => TEAM;

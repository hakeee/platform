/** The demo's client records (the app's own data; in a real app a module owns these). */
export const DEMO_CLIENTS = [
  { id: 4, name: "Anna Novak", email: "anna@example.com", dog: "Rex", breed: "Border collie, 2 years", note: "Puppy course finished; recall training now." },
  { id: 5, name: "Petr Svoboda", email: "petr@example.com", dog: "Bára", breed: "Mixed breed, 7 years", note: "Loose-lead walking in town." },
] as const;

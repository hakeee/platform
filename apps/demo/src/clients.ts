import { defineContract } from "@hakeee/module-host";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { lookupQuery } from "@hakeee/module-kit/records";

/** The app's own records; in a real app another module owns them. */
export const CLIENTS = [
  {
    id: 1,
    name: "Anna Malá",
    dog: "Rex",
    breed: "Border collie, 2 years",
    email: "anna@example.com",
    since: "2025-03-02",
    course: "Puppy course, then Recall",
    goals: "Reliable recall in the park; calmer around bikes.",
  },
  {
    id: 2,
    name: "Karel Veselý",
    dog: "Bára",
    breed: "Mixed breed, 7 years",
    email: "old.address@bounce.example",
    since: "2024-09-14",
    course: "Private lessons",
    goals: "Loose-lead walking in town.",
  },
  {
    id: 3,
    name: "Lucie Horáková",
    dog: "Max",
    breed: "Labrador, 1 year",
    email: "lucie@example.com",
    since: "2026-01-20",
    course: "Puppy course",
    goals: "Settle on a mat while guests visit.",
  },
  {
    id: 4,
    name: "Martin Pokorný",
    dog: "Luna",
    breed: "German shepherd, 4 years",
    email: "martin@example.com",
    since: "2026-05-11",
    course: "Agility A",
    goals: "Confidence on the seesaw.",
  },
] as const;

/**
 * The demo's clients as a context source for AI conversations: the ai module
 * asks it what it knows about `client:1` (or for clients by name, to attach),
 * the same way a real app's clients module would.
 */
export const clientsContract = defineContract({ id: "clients", version: 1, queries: { context: contextQuery, lookup: lookupQuery } });

import { describe, expect, it } from "vitest";
import { answerText, checkAnswers, formFields, type FormField } from "./forms.js";

const fields: FormField[] = [
  { key: "intro", label: "Please read", kind: "info", help: "Terms…" },
  { key: "name", label: "Your name", kind: "text", required: true },
  { key: "dogs", label: "Dogs", kind: "number" },
  { key: "born", label: "Born", kind: "date" },
  { key: "size", label: "Size", kind: "choice", choices: ["small", "big"] },
  { key: "likes", label: "Likes", kind: "multiChoice", choices: ["balls", "food"] },
  { key: "photos", label: "Photos OK", kind: "yesNo" },
  { key: "agree", label: "I agree", kind: "yesNo", required: true },
  { key: "sign", label: "Signature", kind: "signature", required: true },
];

describe("checkAnswers", () => {
  it("keeps valid answers, trims and converts, drops unknown keys", () => {
    expect(
      checkAnswers(fields, {
        name: "  Anna ",
        dogs: "2",
        born: "2024-05-01",
        size: "big",
        likes: ["food", "food"],
        photos: false,
        agree: true,
        sign: "Anna Malá",
        intro: "x",
        extra: "y",
      }),
    ).toEqual({
      answers: { name: "Anna", dogs: 2, born: "2024-05-01", size: "big", likes: ["food"], photos: false, agree: true, sign: "Anna Malá" },
      problems: [],
    });
  });

  it("reports what's missing or wrong; a required yes/no must be yes", () => {
    expect(checkAnswers(fields, { name: " ", dogs: "many", born: "1.5.2024", size: "huge", likes: ["toys"], agree: false, sign: "A" }).problems).toEqual([
      { key: "name", problem: "required" },
      { key: "dogs", problem: "invalid" },
      { key: "born", problem: "invalid" },
      { key: "size", problem: "invalid" },
      { key: "likes", problem: "invalid" },
      { key: "agree", problem: "required" },
      { key: "sign", problem: "invalid" },
    ]);
  });

  it("checks a form's fields: unique keys, choices for choice fields", () => {
    expect(formFields.safeParse(fields).success).toBe(true);
    expect(
      formFields
        .safeParse([
          { key: "a", label: "A", kind: "text" },
          { key: "a", label: "B", kind: "choice" },
        ])
        .error?.issues.map((i) => i.message),
    ).toEqual(['the key "a" is used twice', '"B" needs choices']);
  });

  it("shows answers as text", () => {
    expect(answerText(fields[5]!, ["balls", "food"])).toBe("balls, food");
    expect(answerText(fields[6]!, true, { yes: "ano", no: "ne" })).toBe("ano");
    expect(answerText(fields[2]!, 3)).toBe("3");
    expect(answerText(fields[1]!, undefined)).toBe("");
  });
});

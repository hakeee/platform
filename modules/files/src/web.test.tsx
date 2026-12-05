import { button, byLabel, click, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { filesContract } from "./contract.js";
import { createFilesServer } from "./server.js";
import { filesWeb, formatSize } from "./web.js";

// An app's client page with files on it.
const clientsContract = defineContract({
  id: "clients",
  version: 1,
  pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } },
});
const clients = webModule({ contract: clientsContract, requires: [filesContract] });
const clientsWeb = clients.define({
  pages: {
    detail: ({ params }: PageProps<typeof clientsContract.pages.detail>) => (
      <clients.Component of={filesContract.components.FilesPanel} target={`client:${params.id}`} />
    ),
  },
});

// User 1 manages all files; everyone may see client 4.
const access = (caller: { userId: number }, action: string) => action !== "files:manageAll" || caller.userId === 1;

afterEach(unmountWeb);

function setup(userId = 1) {
  const t = createTestHost([createFilesServer({ dir: mkdtempSync(join(tmpdir(), "files-web-")), access: { client: () => true }, maxBytes: 1000 })], {
    authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never,
  });
  const files = t.host.client(filesContract);
  const web = mountWeb(t, { serve: [filesContract], modules: [clientsWeb, filesWeb], path: "/clients/4", language: "cs", userId, access });
  return { ...t, files, web };
}

const text = () => document.body.textContent ?? "";
const row = (id: number) => document.querySelector<HTMLElement>(`[data-file="${id}"]`)!;
/** Picks files in the panel's file input, as the browser's dialog would. */
async function pick(...chosen: File[]) {
  const input = byLabel<HTMLInputElement>("Vybrat soubory");
  Object.defineProperty(input, "files", { value: chosen, configurable: true });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
}

describe("FilesPanel", () => {
  it("uploads picked files, lists them with size and uploader, and links downloads", async () => {
    const { files, as } = setup();
    await until(() => expect(text()).toContain("Zatím žádné soubory."));

    await pick(new File(["%PDF-1.7 smlouva"], "smlouva.pdf", { type: "application/pdf" }), new File(["ahoj"], "poznámka.txt", { type: "text/plain" }));
    await until(() => expect(text()).toContain("2 soubory"));
    const list = await files.queries.list(as(1, 1), { ref: "client:4" });
    expect(list.map((f) => f.name).sort()).toEqual(["poznámka.txt", "smlouva.pdf"]);
    const pdf = list.find((f) => f.name === "smlouva.pdf")!;
    const link = row(pdf.id).querySelector("a")!;
    expect(link.getAttribute("href")).toBe(`/m/files/download/${pdf.id}`);
    expect(row(pdf.id).textContent).toContain("nahrál(a) vy");
    expect(row(pdf.id).textContent).toContain("16 B");
  });

  it("explains refused uploads per file and still uploads the rest", async () => {
    setup();
    await until(() => expect(text()).toContain("Zatím žádné soubory."));
    await pick(
      new File(["MZ"], "virus.exe", { type: "application/x-msdownload" }),
      new File(["x".repeat(2000)], "velký.pdf", { type: "application/pdf" }),
      new File(["ok"], "ok.txt", { type: "text/plain" }),
    );
    await until(() => expect(text()).toContain("1 soubor"));
    expect(text()).toContain("virus.exe: soubory tohoto typu nelze nahrát.");
    expect(text()).toContain("velký.pdf: soubor je příliš velký, nebo je úložiště plné.");
    expect(text()).toContain("ok.txt");
  });

  it("archives only for the uploader or a manager, and removes files from the record", async () => {
    const { files, as, sqlite, web } = setup(2);
    sqlite.prepare("UPDATE user SET display_name = ? WHERE id = ?").run("Tereza", 3);
    const own = await files.commands.upload(as(2, 1), { ref: "client:4", name: "moje.txt", mimeType: "text/plain", base64: btoa("a") });
    const hers = await files.commands.upload(as(3, 1), { ref: "client:4", name: "její.txt", mimeType: "text/plain", base64: btoa("b") });
    await files.commands.link(as(3, 1), { id: hers.id, ref: "client:5" });
    web.remount();

    await until(() => expect(row(hers.id).textContent).toContain("nahrál(a) Tereza"));
    expect(row(own.id).textContent).toContain("Archivovat");
    expect(row(hers.id).textContent).not.toContain("Archivovat");

    await click(button("Archivovat", row(own.id)));
    await until(() => expect(document.querySelector(`[data-file="${own.id}"]`)).toBeNull());
    await click(byLabel("Zobrazit archivované"));
    await until(() => expect(row(own.id).textContent).toContain("Archivovaný"));

    await click(button("Odebrat odsud", row(hers.id)));
    expect(text()).toContain("Odebrat její.txt z tohoto záznamu? Jinde zůstane připojený.");
    await click(button("Odebrat", row(hers.id)));
    await until(() => expect(document.querySelector(`[data-file="${hers.id}"]`)).toBeNull());
    expect((await files.queries.list(as(3, 1), { ref: "client:5" })).map((f) => f.id)).toEqual([hers.id]);
  });

  it("formats sizes in the user's language and is translated completely", () => {
    expect(formatSize(512, "cs")).toBe("512 B");
    expect(formatSize(12_800, "cs")).toMatch(/^12,5\s?kB$/);
    expect(formatSize(3.4 * 1024 ** 2, "en")).toMatch(/^3\.4\s?MB$/);
    const host = createWebHost({ modules: [filesWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});

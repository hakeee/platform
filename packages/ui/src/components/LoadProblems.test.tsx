import { LanguageProvider } from "@hakeee/i18n/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { failedToLoad, LoadProblems, retryFailedLoads } from "./LoadProblems.js";

const failing = (status: number) => Object.assign(new Error("failed"), { status });

function Page({ load }: { load: () => Promise<string[]> }) {
  const clients = useQuery({ queryKey: ["clients"], queryFn: load });
  return <p>{clients.data?.length ? clients.data.join(", ") : "No clients yet."}</p>;
}

describe("LoadProblems", () => {
  it("warns while something on the screen didn't load, and Try again loads it", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let up = false;
    const load = async () => {
      if (!up) throw failing(500);
      return ["Anna"];
    };
    render(
      <LanguageProvider language="cs">
        <QueryClientProvider client={queryClient}>
          <LoadProblems />
          <Page load={load} />
        </QueryClientProvider>
      </LanguageProvider>,
    );
    await screen.findByText("Něco se nenačetlo, takže to, co vidíte, nemusí být úplné.");
    up = true;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Zkusit znovu" })));
    await screen.findByText("Anna");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("says nothing about refusals, which are answers", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <LoadProblems />
        <Page load={async () => Promise.reject(failing(403))} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(queryClient.getQueryState(["clients"])?.status).toBe("error"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("retries network and server failures twice, refusals never", () => {
    expect([failedToLoad(new TypeError("Failed to fetch")), failedToLoad(failing(502)), failedToLoad(failing(429)), failedToLoad(failing(404))]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect([retryFailedLoads(0, failing(500)), retryFailedLoads(2, failing(500)), retryFailedLoads(0, failing(403))]).toEqual([true, false, false]);
  });
});

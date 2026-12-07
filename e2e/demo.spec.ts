import { expect, test } from "@playwright/test";

/**
 * Signed-out checks on the demo deal. It has no link in the app any more
 * (the tour replaced it), but its page still opens by direct link without
 * login, shows its ledger and the SAMPLE label, and the write API refuses
 * edits (401/403). The demo deal is only ever read here.
 */
test("demo deal: readable signed out by direct link, and read-only through the API", async ({ page, request }) => {
  // GET /api/deals still serves the demo deal without login
  const list = await request.get("/api/deals");
  expect(list.ok()).toBeTruthy();
  const demo = ((await list.json()) as { deals: { id: string; is_demo: boolean }[] }).deals.find((d) => d.is_demo);
  expect(demo).toBeTruthy();
  const demoId = (demo as { id: string }).id;

  await page.goto(`/deal/${demoId}`);
  await expect(page.getByText("GlowSkincare MY (SAMPLE)")).toBeVisible();
  await expect(page.getByText("Sample data — this demo campaign is labelled as sample and needs no login.")).toBeVisible();

  // the open ask is shown, but the demo is read-only: no decision buttons
  await expect(page.getByText("New ask from the brand")).toBeVisible();
  for (const name of ["Pushed back", "Re-priced", "Accepted"]) {
    await expect(page.getByRole("button", { name })).toHaveCount(0);
  }

  // the ledger: at least one term, read from the API the page uses
  const res = await request.get(`/api/deals/${demoId}`);
  expect(res.ok()).toBeTruthy();
  const data = (await res.json()) as {
    terms: { id: string; kind: string; description: string; status: string }[];
  };
  expect(data.terms.length).toBeGreaterThanOrEqual(1);

  // editing the demo deal through the API is refused
  const patch = await request.patch(`/api/deals/${demoId}/terms/${data.terms[0].id}`, {
    data: { status: "agreed" },
  });
  expect([401, 403]).toContain(patch.status());

  // the demo term is unchanged (read-only check, nothing was written)
  const after = await request.get(`/api/deals/${demoId}`);
  const dataAfter = (await after.json()) as { terms: { id: string; status: string }[] };
  const term = dataAfter.terms.find((t) => t.id === data.terms[0].id);
  expect(term?.status).toBe(data.terms[0].status);
});

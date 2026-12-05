import { expect, test } from "@playwright/test";

/**
 * Signed-out checks on the demo deal: it is listed on the login page (a
 * signed-out visit to / goes there), opens
 * without login, shows its ledger and the SAMPLE label, and the write API
 * refuses edits (401/403). The demo deal is only ever read here.
 */
test("demo deal: listed, readable signed out, and read-only through the API", async ({ page, request }) => {
  await page.goto("/");

  const demoLink = page.getByRole("link", { name: /Try the demo deal/ });
  await expect(demoLink).toBeVisible();
  await expect(demoLink.getByText("Sample", { exact: true })).toBeVisible();

  const href = await demoLink.getAttribute("href");
  expect(href).toMatch(/^\/deal\//);
  const demoId = (href as string).split("/").pop() as string;

  await demoLink.click();
  await expect(page.getByText("GlowSkincare MY (SAMPLE)")).toBeVisible();
  await expect(page.getByText("Sample data — this demo deal is labelled as sample and needs no login.")).toBeVisible();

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

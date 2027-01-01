import { describe, expect, it } from "vitest";
import { startLanes } from "./lanes.mjs";

const turn = () => new Promise<void>((done) => setTimeout(done, 1));

describe("startLanes", () => {
  it("runs every job once and answers in the order of the jobs", async () => {
    const jobs = Array.from({ length: 23 }, (_, n) => ({ n, exclusive: n % 3 === 0 }));
    const ran: number[] = [];
    const out = await Promise.all(
      startLanes(jobs, ["a", "b", "c", "d"], async (job) => {
        for (let i = 0; i < (job.n * 7) % 5; i++) await turn();
        ran.push(job.n);
        return job.n;
      }),
    );
    expect(out).toEqual(jobs.map((j) => j.n));
    expect(ran.sort((a, b) => a - b)).toEqual(out);
  });

  it("runs one job per lane, and never two exclusive ones at once", async () => {
    const busy = new Set<string>();
    let exclusive = 0;
    let most = 0;
    const jobs = Array.from({ length: 20 }, (_, n) => ({ exclusive: n < 8 }));
    await Promise.all(
      startLanes(jobs, ["a", "b", "c"], async (job, lane) => {
        expect(busy.has(lane)).toBe(false);
        busy.add(lane);
        most = Math.max(most, busy.size);
        if (job.exclusive) expect(++exclusive).toBe(1);
        await turn();
        if (job.exclusive) exclusive--;
        busy.delete(lane);
      }),
    );
    expect(most).toBe(3);
  });

  it("a job that throws fails alone, an exclusive one too", async () => {
    const jobs = [{ exclusive: true }, { exclusive: true }, {}, {}];
    const out = await Promise.allSettled(
      startLanes(jobs, ["a", "b"], async (job) => {
        if (job === jobs[0] || job === jobs[2]) throw new Error("no");
      }),
    );
    expect(out.map((o) => o.status)).toEqual(["rejected", "fulfilled", "rejected", "fulfilled"]);
  });
});

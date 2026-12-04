import worker from "../src/index";
import { normalize, parseExport, type Days } from "../src/nikasoft";
import { timedEvents, changedEvents } from "../src/planner";
import { plan, deliver } from "../src/queue";
import type { Env } from "../src/model";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const now = Number(url.searchParams.get("now")) || Math.floor(Date.now() / 1000);
    if (url.pathname === "/test/use-cron") {
      await worker.scheduled({cron: url.searchParams.get("cron")!, scheduledTime: now * 1000, noRetry() {}}, env);
      return Response.json({ok: true});
    }
    if (url.pathname === "/test/plan") {
      await plan(env.DB, Math.floor(now / 60) * 60, now);
      return Response.json({ok: true});
    }
    if (url.pathname === "/test/deliver") {
      await deliver(env, now);
      return Response.json({ok: true});
    }
    if (url.pathname === "/test/normalize") {
      return Response.json(normalize(parseExport(await request.text()), url.searchParams.get("day")!));
    }
    if (url.pathname === "/test/events") {
      const {before, after, minute} = await request.json<{before: Days; after: Days; minute: number}>();
      return Response.json({changes: changedEvents(before, after, now, 2), timed: timedEvents(after, minute)});
    }
    return worker.fetch(request, env, ctx);
  },
};

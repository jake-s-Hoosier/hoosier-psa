import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

const viewKey = z.string().regex(/^[a-z0-9._-]{1,60}$/);
const viewBody = z.object({
  columns: z.array(z.string().max(40)).max(60).nullable(),
  sort: z.string().max(40).nullable(),
  dir: z.enum(["asc", "desc"]).nullable(),
});

/** The signed-in person's own settings. Anyone signed in may read and change their own. */
export const meRoutes: FastifyPluginAsync = async (app) => {
  app.get("/views", { config: { perm: "authenticated" } }, async (req) => {
    if (req.memberId === null) return { items: [] };
    const { rows } = await app.pool.query(
      "SELECT view_key AS key, columns, sort, dir FROM iam.member_view WHERE member_id = $1 ORDER BY view_key",
      [req.memberId],
    );
    return { items: rows };
  });

  app.put<{ Params: { key: string } }>(
    "/views/:key",
    { config: { perm: "authenticated" } },
    async (req, reply) => {
      const key = viewKey.parse(req.params.key);
      const body = viewBody.parse(req.body);
      if (req.memberId === null) return reply.code(204).send();
      await app.pool.query(
        `INSERT INTO iam.member_view (member_id, view_key, columns, sort, dir)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (member_id, view_key)
         DO UPDATE SET columns = $3, sort = $4, dir = $5, updated_at = now()`,
        [req.memberId, key, body.columns, body.sort, body.dir],
      );
      return reply.code(204).send();
    },
  );

  app.delete<{ Params: { key: string } }>(
    "/views/:key",
    { config: { perm: "authenticated" } },
    async (req, reply) => {
      const key = viewKey.parse(req.params.key);
      if (req.memberId !== null)
        await app.pool.query("DELETE FROM iam.member_view WHERE member_id = $1 AND view_key = $2", [
          req.memberId,
          key,
        ]);
      return reply.code(204).send();
    },
  );
};

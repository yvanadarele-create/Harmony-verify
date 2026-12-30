import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { authenticate } from "./authenticate.ts";
import { sendError, sendJson } from "./respond.ts";
import { Router, type Method, type RequestContext } from "./router.ts";
import { registerAdamRoutes } from "./routes/adam.ts";
import { registerAdamExplainRoutes } from "./routes/adam-explain.ts";
import { registerAdminBillingRoutes } from "./routes/admin-billing.ts";
import { registerDocumentRoutes } from "./routes/documents.ts";
import { registerAgentRoutes } from "./routes/agents.ts";
import { registerBillingRoutes } from "./routes/billing.ts";
import { registerDashboardRoutes } from "./routes/dashboard.ts";
import { registerMemberRoutes } from "./routes/members.ts";
import { registerApiKeyRoutes } from "./routes/api-keys.ts";
import { registerProviderCredentialRoutes } from "./routes/provider-credentials.ts";
import { registerAuthRoutes } from "./routes/auth.ts";
import { registerEvaluationRoutes } from "./routes/evaluations.ts";
import { registerHealthRoutes } from "./routes/health.ts";
import { registerExpertRoutes } from "./routes/experts.ts";
import { registerCredentialRoutes } from "./routes/credentials.ts";
import { registerCertificationRoutes } from "./routes/certification.ts";
import { registerOrganizationRoutes } from "./routes/organization.ts";
import { NotFound } from "../lib/errors.ts";
import type { Deps } from "./deps.ts";

export function buildRouter(deps: Deps, startedAt = Date.now()): Router {
  const router = new Router();
  registerHealthRoutes(router, deps, startedAt);
  registerAuthRoutes(router, deps);
  registerApiKeyRoutes(router, deps);
  registerProviderCredentialRoutes(router, deps);
  registerEvaluationRoutes(router, deps);
  registerOrganizationRoutes(router, deps);
  registerAgentRoutes(router, deps);
  registerMemberRoutes(router, deps);
  registerExpertRoutes(router, deps);
  registerCredentialRoutes(router, deps);
  registerCertificationRoutes(router, deps);
  registerAdamRoutes(router, deps);
  registerAdamExplainRoutes(router, deps);
  registerDocumentRoutes(router, deps);
  registerDashboardRoutes(router, deps);
  registerBillingRoutes(router, deps);
  registerAdminBillingRoutes(router, deps);
  return router;
}

/** Paths that never attempt authentication, so a health probe costs no query. */
const UNAUTHENTICATED = new Set([
  "/health",
  "/health/ready",
  "/v1/auth/register",
  "/v1/auth/session",
  // What Adam can do and what it costs. Public product facts, already on the
  // website; the Adam page renders its categories from this, and a visitor
  // who is not signed in should see them rather than a 401.
  "/v1/adam/capabilities",
  // Paystack's event delivery. There is no principal to find and there must
  // not be one: the caller is a payment provider, not a customer, and its
  // credential is the HMAC signature over the raw body — checked inside the
  // handler before the body is parsed. Attempting authentication here would
  // only cost a query that can never succeed.
  "/v1/billing/webhook",
]);

export function createRequestHandler(deps: Deps, router = buildRouter(deps)) {
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = randomUUID();
    const started = Date.now();
    res.setHeader("x-request-id", requestId);

    const url = new URL(req.url ?? "/", `http://${req.headers["host"] ?? "localhost"}`);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = (req.method ?? "GET").toUpperCase() as Method;
    const log = deps.log.child({ requestId });

    try {
      const matched = router.match(method === "HEAD" ? "GET" : method, path);

      if (matched === null) throw new NotFound(`No route for ${method} ${path}.`);
      if ("allowed" in matched) {
        sendJson(
          res,
          405,
          {
            error: {
              code: "method_not_allowed",
              message: `${method} is not supported here. Try ${matched.allowed.join(", ")}.`,
              details: null,
              requestId,
            },
          },
          { allow: matched.allowed.join(", ") },
        );
        return;
      }

      const ctx: RequestContext = {
        req,
        res,
        params: matched.params,
        query: url.searchParams,
        requestId,
        path,
        method,
        body: async <T>(parse: (value: unknown) => T) => parse(undefined as unknown),
      };

      // Authentication is attempted once, before the handler, and a bad
      // credential simply yields no principal — each handler then decides
      // between 401 and 404, which is how the expert-style hiding of
      // resources stays possible.
      if (!UNAUTHENTICATED.has(path)) {
        const principal = await authenticate(req, deps.db);
        if (principal) {
          ctx.principal = principal;
          Object.assign(log, deps.log.child({ requestId, org: principal.organizationId }));
        }
      }

      await matched.handler(ctx);

      log.info("request", {
        method,
        path: matched.pattern,
        status: res.statusCode,
        ms: Date.now() - started,
      });
    } catch (err) {
      sendError(res, err, requestId, log);
    }
  };
}

export function startServer(deps: Deps): { server: Server; close: () => Promise<void> } {
  const handler = createRequestHandler(deps);
  const server = createServer((req, res) => {
    void handler(req, res);
  });

  // A request that never finishes must not hold a socket forever.
  server.requestTimeout = 30_000;
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 10_000;

  server.listen(deps.config.port, deps.config.host, () => {
    deps.log.info("http listening", { host: deps.config.host, port: deps.config.port });
  });

  return {
    server,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

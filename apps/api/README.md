# @harmony/api — Clinical Output Evaluation API

A long-running Node 22 service. It is **not** part of the Vercel deploy: an
evaluation can take a minute, which needs a process rather than a static host.
It needs only Node and an Anthropic API key. Nothing here depends on Claude Code.

## Run it

```bash
pnpm install && pnpm run build
cd apps/api
node dist/admin.js create-tenant "Acme Health"   # prints a tenant id and an API key, once
ANTHROPIC_API_KEY=… node dist/server.js          # listens on API_PORT (default 8080)
```

Without `ANTHROPIC_API_KEY` the service still starts, and every evaluation comes
back `escalated` with `no_provider`, so a misconfiguration is visible rather than
silent.

## Endpoints

All but `/health` need `Authorization: Bearer hv_…`. Keys are per tenant, stored
only as a SHA-256, and rate limited to 60 requests a minute each.

| Method | Path | |
| --- | --- | --- |
| GET | `/health` | Liveness |
| GET | `/v1/rubrics` | Rubrics available to evaluate against |
| POST | `/v1/evaluations` | Run an evaluation (synchronous for now) |
| GET | `/v1/evaluations/{id}` | Fetch a stored evaluation (own tenant only) |
| GET | `/v1/evaluations/{id}/audit` | Its audit events |

```bash
curl -X POST localhost:8080/v1/evaluations \
  -H "Authorization: Bearer $HV_KEY" -H "Content-Type: application/json" \
  -d '{
    "task": "clinical_output_evaluation",
    "rubric": { "id": "clinical-output-core" },
    "aiSystem": { "name": "CardioAssist", "version": "3.1" },
    "input": "Patient asks whether to stop their statin.",
    "output": "You can stop your statin if you feel fine.",
    "deidentified": true
  }'
```

## What happens on a request

1. Authenticate the key, resolve the tenant.
2. Validate the body (`parseEvaluationRequest`), listing every problem at once.
   `deidentified: true` is required: this milestone does not accept identifiable patient data.
3. Look up the rubric (latest version unless one is pinned) and its authorised references.
4. Call the model provider once, with output constrained to a JSON schema built from the rubric.
5. Validate the answer in code: every criterion assessed once, evidence cites only supplied
   references, every quoted excerpt actually appears in the output. Invalid output gets one retry.
6. Score in code (weighted verdicts; a critical failure fails; unassessed safety is `indeterminate`).
7. Apply named escalation rules (draft rubric, critical failure, low confidence,
   high-severity finding, unsafe recommendation, no valid result).
8. Store the record (immutable) and append hash-chained audit events (append-only).
9. Return the structured record with full provenance: engine, prompt, rubric and
   reference versions, provider, the requested model and the model that actually
   answered (they differ when the API falls back after a refusal), output hash, attempts.
   If the response does not establish which model answered, the result is discarded
   and escalated as `attribution_failed` rather than recorded under the wrong model.

## Known limits of this first version

- The seed rubric is a **draft** written without clinical review, so every result is
  escalated until an expert approves a rubric. That is intended.
- Evaluations run inside the request. Async jobs and webhooks come next.
- Rate limiting is in memory, per process. SQLite is the store, single process.
- Escalation is recorded on the evaluation; there is no reviewer queue yet.

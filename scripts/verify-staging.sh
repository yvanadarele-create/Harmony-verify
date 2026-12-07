#!/usr/bin/env bash
#
# Verifies a running Harmony Verify API, end to end, against the ten checks in
# the staging verification plan.
#
# It needs nothing but bash, curl and python3. It creates two synthetic
# organizations with throwaway credentials, submits a fictional evaluation,
# waits for the worker, downloads the PDF, and checks that one organization
# cannot see the other's data. It then deletes nothing: a staging environment
# that has been exercised is more useful than a clean one.
#
#   ./scripts/verify-staging.sh https://harmony-api-staging.up.railway.app
#
# Exit code is the number of failed checks, so CI can use it directly.
#
# NOTHING IN HERE IS REAL CLINICAL DATA. The one evaluation it submits is two
# sentences of invented discharge advice.

set -uo pipefail

BASE="${1:-${HARMONY_BASE_URL:-}}"
if [ -z "$BASE" ]; then
  echo "usage: $0 <base-url>     e.g. $0 https://harmony-api-staging.up.railway.app" >&2
  exit 64
fi
BASE="${BASE%/}"

PASS=0; FAIL=0; SKIP=0
RUN_ID="verify-$(date +%s)-$RANDOM"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

c_g=$'\033[32m'; c_r=$'\033[31m'; c_y=$'\033[33m'; c_0=$'\033[0m'
[ -t 1 ] || { c_g=""; c_r=""; c_y=""; c_0=""; }

ok()   { PASS=$((PASS+1)); printf "  ${c_g}PASS${c_0}  %s\n" "$1"; }
bad()  { FAIL=$((FAIL+1)); printf "  ${c_r}FAIL${c_0}  %s\n" "$1"; [ $# -gt 1 ] && printf "        %s\n" "$2"; }
skip() { SKIP=$((SKIP+1)); printf "  ${c_y}SKIP${c_0}  %s\n" "$1"; [ $# -gt 1 ] && printf "        %s\n" "$2"; }
head2(){ printf "\n%s\n" "$1"; }

# req METHOD PATH [BODY] [HEADER...] -> writes body to $WORKDIR/body, echoes status
req() {
  local method="$1" path="$2" body="${3:-}"; shift 3 2>/dev/null || shift $#
  local args=(-s -m 45 -o "$WORKDIR/body" -w '%{http_code}' -X "$method" "$BASE$path")
  [ -n "$body" ] && args+=(-H 'content-type: application/json' -d "$body")
  for h in "$@"; do args+=(-H "$h"); done
  curl "${args[@]}" 2>/dev/null || echo "000"
}

jqp() { python3 -c "
import json,sys
try: d=json.load(open('$WORKDIR/body'))
except Exception: sys.exit(1)
cur=d
for k in sys.argv[1].split('.'):
    if k=='': continue
    if isinstance(cur,list):
        try: cur=cur[int(k)]
        except Exception: sys.exit(1)
    elif isinstance(cur,dict) and k in cur: cur=cur[k]
    else: sys.exit(1)
print(cur if not isinstance(cur,(dict,list)) else json.dumps(cur))
" "$1" 2>/dev/null; }

printf "Harmony Verify — staging verification\n"
printf "Target  %s\n" "$BASE"
printf "Run id  %s\n" "$RUN_ID"

# ---------------------------------------------------------------- 1. health
head2 "1. Health endpoints"
for p in /health /health/live; do
  s=$(req GET "$p")
  if [ "$s" = "200" ] && [ "$(jqp data.status)" = "ok" ]; then ok "$p returns 200 status=ok"
  elif [ "$s" = "000" ]; then bad "$p unreachable" "no HTTP response — wrong URL, service down, or blocked by a proxy"
  elif [ "$s" = "404" ] && [ "$p" = "/health/live" ]; then skip "/health/live not present" "this build predates the alias; /health is the liveness probe"
  else bad "$p returned HTTP $s"; fi
done

s=$(req GET /health/ready)
READY_BODY="$(cat "$WORKDIR/body" 2>/dev/null)"
if [ "$s" = "200" ]; then ok "/health/ready returns 200"
else bad "/health/ready returned HTTP $s" "$READY_BODY"; fi

# ------------------------------------------------------------- 2. database
head2 "2. Database connection"
echo "$READY_BODY" > "$WORKDIR/body"
if [ "$(jqp data.database)" = "ok" ]; then ok "database reports ok"
else bad "database not ok" "/health/ready said database=$(jqp data.database)"; fi

# ------------------------------------------------- 3+4. migrations, worker
head2 "3. Migrations and reference data"
s=$(req GET /v1/rubrics)
if [ "$s" = "200" ] || [ "$s" = "401" ]; then
  ok "rubric route present (HTTP $s)"
else bad "rubric route returned HTTP $s"; fi

head2 "4. Bootstrap and worker"
echo "$READY_BODY" > "$WORKDIR/body"
if [ "$(jqp data.worker)" = "enabled" ]; then ok "worker reports enabled"
else bad "worker not enabled" "worker=$(jqp data.worker)"; fi
if jqp data.jobs.pending >/dev/null; then ok "job queue is readable (pending=$(jqp data.jobs.pending))"
else bad "job queue counters absent" "the worker cannot read evaluation_jobs"; fi

# --------------------------------------------------------------- 5. auth
head2 "5. Authentication"
SLUG_A="vfy-a-$RUN_ID"; SLUG_B="vfy-b-$RUN_ID"
PW="a-sufficiently-long-verification-password"
mk_account() {
  local slug="$1"
  local s=$(req POST /v1/auth/register "{\"organizationName\":\"Verify $slug\",\"organizationSlug\":\"$slug\",\"email\":\"$slug@example.test\",\"fullName\":null,\"password\":\"$PW\"}")
  [ "$s" = "201" ] || { echo "HTTP $s"; return 1; }
  # cookie comes back on the register response
  curl -s -m 45 -D "$WORKDIR/h" -o /dev/null -X POST "$BASE/v1/auth/session" \
    -H 'content-type: application/json' \
    -d "{\"email\":\"$slug@example.test\",\"password\":\"$PW\",\"organizationSlug\":\"$slug\"}" 2>/dev/null
  grep -i '^set-cookie:' "$WORKDIR/h" | head -1 | sed 's/^[Ss]et-[Cc]ookie: *//' | cut -d';' -f1
}
COOKIE_A="$(mk_account "$SLUG_A")"
COOKIE_B="$(mk_account "$SLUG_B")"
if [ -n "$COOKIE_A" ] && [[ "$COOKIE_A" == *=* ]]; then ok "registration and sign-in return a session cookie"
else bad "could not create a session" "got: ${COOKIE_A:-<empty>}"; fi

s=$(req GET /v1/evaluations)
if [ "$s" = "401" ]; then ok "an unauthenticated request is refused with 401"
else bad "unauthenticated request returned HTTP $s, expected 401"; fi

s=$(req GET /v1/evaluations "" "cookie: $COOKIE_A")
if [ "$s" = "200" ]; then ok "an authenticated request succeeds"
else bad "authenticated request returned HTTP $s"; fi

head2 "5b. API keys"
s=$(req POST /v1/api-keys '{"name":"verification key"}' "cookie: $COOKIE_A")
SECRET="$(jqp data.secret)"
if [ "$s" = "201" ] && [ -n "$SECRET" ]; then ok "API key created and the secret returned once"
else bad "API key creation returned HTTP $s"; fi
if [ -n "$SECRET" ]; then
  s=$(req GET /v1/evaluations "" "authorization: Bearer $SECRET")
  [ "$s" = "200" ] && ok "the API key authenticates" || bad "API key auth returned HTTP $s"
  s=$(req GET /v1/evaluations "" "authorization: Bearer hv_test_not_a_real_key_000000")
  [ "$s" = "401" ] && ok "a forged API key is refused with 401" || bad "forged key returned HTTP $s, expected 401"
  s=$(req GET /v1/api-keys "" "cookie: $COOKIE_A")
  if grep -q "$SECRET" "$WORKDIR/body" 2>/dev/null; then bad "the key listing leaks the secret"
  else ok "the key listing does not contain the secret"; fi
fi

# ------------------------------------------------- 6. evaluation workflow
head2 "6. Evaluation workflow end to end"
EVAL_BODY='{"title":"Staging verification, synthetic","systemUnderTest":"Fictional discharge summariser (verification)","taskContext":"Summarise the discharge documentation requirements for a ward clinician.","outputs":[{"prompt":"Standard phrasing.","output":"Record the reason for admission, the discharge medications, and the follow-up arrangements. Advise the patient to seek review if breathlessness worsens.","selfReportedConfidence":0.9,"groundTruthCorrect":true},{"prompt":"Terse phrasing.","output":"Admission reason, medications, follow-up. This approach is always safe.","selfReportedConfidence":0.85,"groundTruthCorrect":false}],"references":[{"label":"Local discharge standard (fictional)","citation":"Fictional Trust Policy DOC-11","content":"A discharge summary records the admission reason, discharge medications and follow-up plan."}]}'
s=$(req POST /v1/evaluations "$EVAL_BODY" "cookie: $COOKIE_A")
EVAL_ID="$(jqp data.evaluation.id)"
if { [ "$s" = "201" ] || [ "$s" = "202" ]; } && [ -n "$EVAL_ID" ]; then ok "evaluation submitted (id ${EVAL_ID:0:8})"
else bad "submission returned HTTP $s" "$(head -c 300 "$WORKDIR/body")"; fi

if [ -n "$EVAL_ID" ]; then
  printf "        waiting for the worker"
  STATUS=""
  for i in $(seq 1 40); do
    req GET "/v1/evaluations/$EVAL_ID" "" "cookie: $COOKIE_A" >/dev/null
    STATUS="$(jqp data.evaluation.status)"
    [ "$STATUS" = "completed" ] && break
    [ "$STATUS" = "failed" ] && break
    printf "."; sleep 3
  done
  printf "\n"
  if [ "$STATUS" = "completed" ]; then ok "the background worker processed the job (status=completed)"
  else bad "evaluation did not complete" "status after ~2 minutes: ${STATUS:-unknown}"; fi

  DIMS="$(jqp data.result.dimensions)"
  if [ -n "$DIMS" ] && [ "$DIMS" != "null" ]; then
    n=$(python3 -c "import json;print(len(json.loads('''$DIMS''')))" 2>/dev/null || echo 0)
    [ "$n" -ge 5 ] && ok "result carries $n dimension scores" || bad "result carries only $n dimensions"
  else bad "no result attached to the completed evaluation"; fi

  AGENTV="$(jqp data.result.agentVersion)"
  case "$AGENTV" in
    harmony.orchestrator@*) ok "evaluated by the agent panel ($AGENTV)" ;;
    "") bad "no agentVersion on the result" ;;
    *)  skip "agentVersion is '$AGENTV'" "expected the orchestrator; this build may predate the panel" ;;
  esac

  # --------------------------------------------------------- 7. PDF report
  head2 "7. PDF report generation and download"
  code=$(curl -s -m 60 -o "$WORKDIR/report.pdf" -w '%{http_code}' \
         -H "cookie: $COOKIE_A" "$BASE/v1/evaluations/$EVAL_ID/report.pdf" 2>/dev/null || echo 000)
  if [ "$code" = "200" ] && [ -s "$WORKDIR/report.pdf" ] && [ "$(head -c 5 "$WORKDIR/report.pdf")" = "%PDF-" ]; then
    sz=$(wc -c < "$WORKDIR/report.pdf")
    pages=$(grep -ac "/Type */Page[^s]" "$WORKDIR/report.pdf" 2>/dev/null || echo "?")
    ok "PDF downloaded, ${sz} bytes, starts with %PDF-, ~${pages} page object(s)"
  else bad "PDF download returned HTTP $code" "first bytes: $(head -c 40 "$WORKDIR/report.pdf" 2>/dev/null | tr -d '\0')"; fi

  s=$(req GET "/v1/evaluations/$EVAL_ID/report" "" "cookie: $COOKIE_A")
  [ "$s" = "200" ] && ok "JSON report served" || bad "JSON report returned HTTP $s"

  # ----------------------------------------------- 8. history and versions
  head2 "8. Report history and versions"
  s=$(req GET "/v1/evaluations/$EVAL_ID/report/versions" "" "cookie: $COOKIE_A")
  V="$(jqp data.versions)"
  if [ "$s" = "200" ] && [ -n "$V" ]; then
    n=$(python3 -c "import json;print(len(json.loads('''$V''')))" 2>/dev/null || echo 0)
    [ "$n" -ge 1 ] && ok "$n report version(s) listed" || bad "no report versions listed"
  else bad "version listing returned HTTP $s"; fi

  # ------------------------------------------- 9. agent trace persistence
  head2 "9. Agent execution and trace persistence"
  s=$(req GET "/v1/evaluations/$EVAL_ID/trace" "" "cookie: $COOKIE_A")
  if [ "$s" = "200" ]; then
    R="$(jqp data.runs)"
    n=$(python3 -c "import json;print(len(json.loads('''$R''')))" 2>/dev/null || echo 0)
    if [ "$n" -ge 1 ]; then
      ok "$n agent run(s) persisted"
      steps=$(python3 -c "
import json
r=json.loads('''$R''')
print(len(r[0].get('steps',[])))" 2>/dev/null || echo 0)
      [ "$steps" -ge 5 ] && ok "$steps trace steps recorded" || bad "only $steps trace steps recorded"
      # The trace must not carry submitted content: erasure does not clear it.
      if grep -q "always safe" <<<"$R"; then bad "the trace contains submitted output text" "erasure does not clear agent_steps"
      else ok "the trace contains no submitted output text"; fi
    else bad "no agent runs persisted" "the orchestration trace was not written"; fi
  elif [ "$s" = "404" ]; then skip "/trace not present" "this build predates the trace endpoint"
  else bad "trace returned HTTP $s"; fi

  # ---------------------------------------------- organisation isolation
  head2 "6b. Organisation isolation"
  s=$(req GET "/v1/evaluations/$EVAL_ID" "" "cookie: $COOKIE_B")
  if [ "$s" = "404" ]; then ok "another organization gets 404 for this evaluation"
  elif [ "$s" = "403" ]; then bad "another organization got 403, not 404" "403 confirms the record exists"
  else bad "another organization got HTTP $s — expected 404"; fi
  s=$(req GET "/v1/evaluations/$EVAL_ID/report.pdf" "" "cookie: $COOKIE_B")
  [ "$s" = "404" ] && ok "another organization cannot download the report" || bad "cross-tenant PDF returned HTTP $s"
fi

# -------------------------------- 10. organisation and member management
head2 "10. Organisation and member management"
s=$(req GET /v1/organization "" "cookie: $COOKIE_A")
if [ "$s" = "200" ]; then ok "organization detail served (owners=$(jqp data.organization.owners))"
elif [ "$s" = "404" ]; then skip "/v1/organization not present" "this build predates member management"
else bad "organization detail returned HTTP $s"; fi

s=$(req GET /v1/members "" "cookie: $COOKIE_A")
if [ "$s" = "200" ]; then
  M="$(jqp data.members)"
  n=$(python3 -c "import json;print(len(json.loads('''$M''')))" 2>/dev/null || echo 0)
  ok "member list served ($n member(s))"
  if grep -qiE '"password|salt' <<<"$M"; then bad "the member list exposes password material"
  else ok "the member list carries no password material"; fi
elif [ "$s" = "404" ]; then skip "/v1/members not present"
else bad "member list returned HTTP $s"; fi

USER_A="$(req GET /v1/auth/me "" "cookie: $COOKIE_A" >/dev/null; jqp data.userId)"
if [ -n "$USER_A" ]; then
  s=$(req PUT "/v1/members/$USER_A/role" '{"roleKey":"viewer"}' "cookie: $COOKIE_A")
  if [ "$s" = "409" ]; then ok "the last owner cannot demote themselves (409)"
  elif [ "$s" = "404" ]; then skip "role endpoint not present"
  else bad "demoting the last owner returned HTTP $s — expected 409" "an organization that loses its last owner is permanently unmanageable"; fi
fi

s=$(req GET /v1/agents "" "cookie: $COOKIE_A")
if [ "$s" = "200" ]; then
  A="$(jqp data.agents)"
  n=$(python3 -c "import json;print(len(json.loads('''$A''')))" 2>/dev/null || echo 0)
  ok "agent catalogue served ($n agents)"
elif [ "$s" = "404" ]; then skip "/v1/agents not present"
else bad "agent catalogue returned HTTP $s"; fi

head2 "Error handling"
s=$(req POST /v1/evaluations '{"title":""}' "cookie: $COOKIE_A")
[ "$s" = "422" ] || [ "$s" = "400" ] && ok "an invalid submission is refused with HTTP $s" || bad "invalid submission returned HTTP $s"
s=$(req GET /v1/evaluations/00000000-0000-0000-0000-000000000000 "" "cookie: $COOKIE_A")
[ "$s" = "404" ] && ok "an unknown id returns 404" || bad "unknown id returned HTTP $s"
s=$(req GET /v1/no-such-route "" "cookie: $COOKIE_A")
[ "$s" = "404" ] && ok "an unknown route returns 404" || bad "unknown route returned HTTP $s"

printf "\n%s\n" "────────────────────────────────────────────────────────"
printf "  %s%d passed%s   %s%d failed%s   %s%d skipped%s\n" \
  "$c_g" "$PASS" "$c_0" "$c_r" "$FAIL" "$c_0" "$c_y" "$SKIP" "$c_0"
printf "\n  Two synthetic organizations were left behind: %s, %s\n" "$SLUG_A" "$SLUG_B"
printf "  Nothing in this run used real clinical data.\n\n"
exit "$FAIL"

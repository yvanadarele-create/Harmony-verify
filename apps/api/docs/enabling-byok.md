# Turning on bring-your-own-key

Everything for BYOK is built and deployed. It reports `off` because the one
thing it needs is a secret, and a secret has to be created by a person rather
than generated into a log, a transcript or a commit.

This is that one step. It takes about two minutes.

---

## 1. Generate the key, on your own machine

It must decode to **exactly 32 bytes**. Pick the line for your system:

**macOS or Linux**

```bash
openssl rand -base64 32
```

**Windows (PowerShell)**

```powershell
$b = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
[Convert]::ToBase64String($b)
```

Either gives you 44 characters ending in `=`. **Copy all 44, including the
trailing `=`.**

> **Do not use an "online key generator" website.** That site would then know
> the key that unlocks every provider credential your customers store. The
> commands above generate it locally and send it nowhere.

---

## 2. Put it in Railway

Project **harmony-verify-staging** → service **harmony-api** → **Variables** →
**New Variable**.

| Field | Value |
| --- | --- |
| Name | `CREDENTIAL_ENCRYPTION_KEYS` |
| Value | `1:` followed immediately by what you generated |

So the value looks like `1:AbCd…XyZ=` — the digit `1`, a colon, then the 44
characters. No space after the colon.

The `1` is a version number, and it is there so the key can be rotated later
without a flag day. See **Rotating it** at the end.

Railway redeploys the service when a variable changes. You do not need to do
anything else.

---

## 3. Check it worked

Two ways, either is enough.

**In the Railway logs**, the line that starts `starting` now reads:

```
bringYourOwnKey: "available"
```

It said `"off"` before.

**In the product**, sign in and open **Model provider** in the workspace. The
red "Not available on this deployment" box is gone and the form is there.

### If the service will not start

A value that is not exactly 32 bytes is refused at boot, on purpose, with a
message naming the problem:

```
Credential encryption key v1 must be 32 bytes, got 6.
```

The usual cause is a truncated paste — the trailing `=` left off, or only part
of the string copied. Correct the variable, or delete it entirely to get back
to where you started. Nothing is damaged either way.

---

## 4. Connect a provider key

Workspace → **Model provider** → choose Anthropic or OpenAI, type the model
name, paste the key from that vendor, **Connect**.

From then on:

- the agents run evaluations on that key;
- Adam will answer questions about a verification, and the panel says the
  answers ran on your own key;
- our spend ceilings no longer apply to those runs, so **set your cap in the
  vendor's own console**;
- removing the key stops both immediately.

---

## Keep the encryption key somewhere safe

Put it in a password manager, now, before you need it.

Every provider credential your customers store is sealed with it. If it is
lost, those credentials cannot be opened again — not by you, not by anyone —
and every customer would have to connect their key afresh. The product fails
safe in that situation rather than silently using the wrong key, but it is
still a bad day.

Never commit it, never paste it into a chat, and never put it in an issue.

## Rotating it

Add a new key in front, keeping the old one:

```
CREDENTIAL_ENCRYPTION_KEYS = 2:<new 44 chars>,1:<old 44 chars>
```

New credentials seal with the highest version; existing ones still open with
the old one. Once every stored credential has been re-entered under the new
key, the `1:` entry can be dropped.

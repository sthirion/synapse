---
name: security-react
description: "React and browser security questions, added to the security checklist. Use when reviewing React frontend changes for security."
---

# Skill: Security Add-on - React

Read with `.claude/skills/security-checklist/SKILL.md`, which has the categories and the findings format. Everything shipped to the browser is public, and every check there can be skipped: the server decides.

## Rendering and URLs

- [ ] **Is `dangerouslySetInnerHTML` given content that a user or another service wrote?**
  Why: it runs their markup as your page (XSS). Markdown and rich text count.
  Safe: render as text, or sanitize with a maintained library (for example DOMPurify) right before rendering.
- [ ] **Does a URL from input reach `window.location`, `window.open`, a DOM `href` or `src`, or an `iframe`?**
  Why: React 19 blocks `javascript:` URLs in its own `href` and `src`, not in these direct calls, and it does not stop `data:` or another site's address.
  Safe: `new URL(value, window.location.origin)`, then allow only the protocols and origins you expect.
- [ ] **Is a `next` or `returnUrl` parameter used for a redirect unchecked?**
  Why: a link to your sign-in page sends the user to an attacker (open redirect).
  Safe: resolve it with `new URL` and require your own origin; a leading `/` alone allows `//other.site`. Check the result too: `/.//other.site` passes both checks and its `pathname` is `//other.site`.
- [ ] **Does a `message` event handler act without checking `event.origin`?**
  Why: any page holding a window reference can send messages.
  Safe: compare with an exact allowed origin, and name the target origin in `postMessage`.

## Secrets and Storage

- [ ] **Is a secret in a `VITE_*` variable, or in client code?**
  Why: Vite builds these values into the bundle that everyone downloads.
  Safe: keep the secret on the server and call it through your API.
- [ ] **Are session tokens kept in `localStorage` or `sessionStorage`?**
  Why: any script on the page can read them.
  Safe: an `httpOnly` cookie set by the server.
- [ ] **Is personal data or a token put in a URL, analytics event or console log?**
  Why: it stays in history, referrers and third-party logs.
  Safe: send it in the request body, and log identifiers only when needed.

## Trust Boundary

- [ ] **Does anything rely on the interface to keep a user out (hidden button, guarded route)?**
  Why: the request can be sent without the interface.
  Safe: the API enforces the rule; the interface only reflects it.
- [ ] **Is cached user data dropped whenever the session ends or the user changes, not only on sign-out?**
  Why: after an expired session or a password reset, the next user of the tab sees it.
  Safe: clear the whole cache in every path that ends a session, and before loading a new user.

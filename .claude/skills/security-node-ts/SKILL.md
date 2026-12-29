---
name: security-node-ts
description: "Node.js and TypeScript backend security questions, added to the security checklist. Use when reviewing Node/TypeScript backend changes for security."
---

# Skill: Security Add-on - Node.js / TypeScript

Read with `.claude/skills/security-checklist/SKILL.md`, which has the categories and the findings format. TypeScript types are gone at run time: a typed request body is still whatever the client sent.

## Input and Data

- [ ] **Is a request object ever written to the database as it came (`update(req.body)`, `{ ...body }`)?**
  Why: the client adds fields such as `role` or `ownerId` (mass assignment).
  Safe: parse with a schema and pass only named fields to the write.
- [ ] **Is every body, query and route parameter parsed at run time, not only cast (`as CreateUser`)?**
  Why: a string can arrive as an array or object and change what a query or comparison does.
  Safe: `createUserSchema.parse(input)` at the route boundary.
- [ ] **Can input supply object keys to a deep merge or a `target[key] = value` loop?**
  Why: `[object Object]` or `constructor.prototype` changes every object (prototype pollution).
  Safe: reject those keys, or use a `Map` or `Object.create(null)`.
- [ ] **Is a file path built from input?**
  Why: `../` leaves the intended folder, and `path.join` does not stop it.
  Safe: `path.resolve(root, name)`, then check the result starts with `root + path.sep`.
- [ ] **Does input reach a shell (`exec`, `execSync`, `shell: true`)?**
  Why: `;`, `&` or backticks run other commands.
  Safe: `execFile` or `spawn` with an argument array and no shell; reject values that start with `-`.
- [ ] **Does a regular expression with nested or overlapping repetition run on input?**
  Why: one crafted string blocks the event loop for everyone (ReDoS).
  Safe: limit the input length first, and simplify the pattern.

## Sessions and Secrets

- [ ] **Do session cookies set `httpOnly`, `secure` and `sameSite`?**
  Why: script or another site can otherwise read or send the session.
  Safe: all three set where the cookie is created, not per environment by hand.
- [ ] **Are tokens, signatures and API keys compared with `===`?**
  Why: the time taken reveals how much matched.
  Safe: hash both to the same length, then `crypto.timingSafeEqual`.
- [ ] **Are secrets and codes generated with `Math.random()`?**
  Why: its output can be predicted.
  Safe: `crypto.randomBytes`, `crypto.randomInt` or `crypto.randomUUID`.
- [ ] **Is a JWT verified with a fixed algorithm list, issuer, audience and expiry?**
  Why: decoding is not verifying.
  Safe: the library's verify call with those options, never its decode call for trust.

## Framework and Network

- [ ] **Is the client address taken from a request header the proxy does not overwrite?**
  Why: with `trust proxy` set to `true`, or a library told to read another header first, the client chooses its own address and escapes rate limits.
  Safe: trust only your proxies, by address or hop count, and read only headers they set.
- [ ] **Is the authorization middleware applied to the new route?**
  Why: a route registered before the middleware, or on another router, skips it.
  Safe: apply it on the router, and allow public routes by name.
- [ ] **Can a rejected promise in a handler reach the client as a stack trace, or stop the process?**
  Why: leaked internals, or one request takes the service down.
  Safe: one error handler that logs the detail and returns a generic message.

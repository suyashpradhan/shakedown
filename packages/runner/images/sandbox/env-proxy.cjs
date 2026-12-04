// Preloaded into every Node process in the sandbox (NODE_OPTIONS=--require).
//
// NODE_USE_ENV_PROXY=1 sends Node's default agents and fetch through the
// proxy, but any `new http.Agent()` or `new https.Agent()` a library makes
// for itself ignores HTTP(S)_PROXY. Stripe's SDK does exactly that. The
// sandbox's only way out is the proxy, so those requests would fail with a
// DNS error (EAI_AGAIN) and the run would blame the docs for our sandbox
// (ADR 0025).
//
// So an Agent constructed directly gets `proxyEnv: process.env`, unless its
// options already say otherwise: Node's own proxy support (22.21+ and 24.5+)
// then does the rest. Classes that extend Agent are left alone: they manage
// their own connections, and some do their own proxying (npm's agent breaks
// with the option added: "Cannot read properties of undefined (reading
// 'protocol')"). The constructors are wrapped in a Proxy rather than
// subclassed, so `instanceof https.Agent` stays true for agents made before
// this ran.
"use strict";

const http = require("node:http");
const https = require("node:https");

for (const mod of [http, https]) {
  const wrapped = new Proxy(mod.Agent, {
    construct(target, args, newTarget) {
      const [options, ...rest] = args;
      const direct = newTarget === wrapped;
      const hasOwnSetting =
        options !== null && typeof options === "object" && "proxyEnv" in options;
      const final = direct && !hasOwnSetting ? { ...options, proxyEnv: process.env } : options;
      return Reflect.construct(target, [final, ...rest], newTarget);
    },
  });
  mod.Agent = wrapped;
}

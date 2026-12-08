import type { ShakedownConfigInput } from "@shakedownhq/shakedown";

// Stripe, in test mode. Needs a test-mode secret key (sk_test_…) in
// STRIPE_SECRET_KEY; a live key is refused. The sandbox only ever sees a
// placeholder: the proxy swaps in the real key on requests to api.stripe.com,
// and nowhere else. Runs create real test-mode objects in your account, so
// writes are allowed (`methods: "any"`); keys are read-only otherwise.
export default {
  models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
  repeats: 3,
  budget: { maxUsdPerRun: 0.5, maxUsdTotal: 3 },
  secrets: [{ env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"], methods: "any" }],
} satisfies ShakedownConfigInput;

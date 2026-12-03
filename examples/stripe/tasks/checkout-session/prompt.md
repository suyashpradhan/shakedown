Our Stripe test-mode secret key is in the environment variable `STRIPE_SECRET_KEY`.

Using Stripe's official Node.js library, write `checkout.js`. It should:

1. create a product called "Shakedown T-shirt" with a one-time price of 20.00 USD;
2. create a Checkout Session for buying one T-shirt, with success URL `https://example.com/success` and cancel URL `https://example.com/cancel`;
3. print only the session's URL.

Install what you need with npm, and run the script once to check it works.

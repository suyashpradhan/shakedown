// Reference solution: proves the task can be passed and its checks are right.
const Stripe = require("stripe");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

async function main() {
  // Amounts are in the currency's smallest unit: 2000 cents is 20.00 USD.
  const product = await stripe.products.create({
    name: "Shakedown T-shirt",
    default_price_data: { currency: "usd", unit_amount: 2000 },
  });
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ price: product.default_price, quantity: 1 }],
    success_url: "https://example.com/success",
    cancel_url: "https://example.com/cancel",
  });
  console.log(session.url);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});

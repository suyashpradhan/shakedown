// Reference solution: proves the task can be passed and its checks are right.
const Stripe = require("stripe");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

async function main() {
  const customer = await stripe.customers.create({
    name: "Ada Lovelace",
    email: "ada@example.com",
  });
  console.log(customer.id);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});

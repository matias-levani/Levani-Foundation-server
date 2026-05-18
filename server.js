/* =========================================================
 * The Levani Foundation , Donation Backend
 *
 * Three endpoints:
 *   POST /api/checkout , creates a Stripe Checkout Session
 *   POST /api/webhook  , Stripe calls this on successful payment
 *   GET  /api/total    , returns the running total raised (read by the website)
 *
 * Total is stored in total.json (a simple file). Good enough
 * for small-scale fundraising; swap for a DB if you grow.
 * ========================================================= */

require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const Stripe = require('stripe');

const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const app = express();
const PORT = process.env.PORT || 4242;

// Where we store the running total. On most free hosts (Render, etc.)
// this file persists for the life of the instance.
const TOTAL_FILE = path.join(__dirname, 'total.json');

function readTotal() {
  try {
    const raw = fs.readFileSync(TOTAL_FILE, 'utf8');
    return JSON.parse(raw).total || 0;
  } catch {
    return 0;
  }
}
function writeTotal(total) {
  fs.writeFileSync(TOTAL_FILE, JSON.stringify({ total, updated: new Date().toISOString() }, null, 2));
}
if (!fs.existsSync(TOTAL_FILE)) writeTotal(0);

// ── CORS (so the static site can call us from another origin) ──
app.use((req, res, next) => {
  const origin = process.env.SITE_ORIGIN || '*';
  res.header('Access-Control-Allow-Origin', origin);
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ── WEBHOOK , must use RAW body for signature verification ──
// Stripe calls this when a checkout succeeds. We add the amount
// to our running total.
app.post('/api/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const sig = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const amountDollars = (session.amount_total || 0) / 100;
    const current = readTotal();
    const next = current + amountDollars;
    writeTotal(next);
    console.log(`💰 +$${amountDollars} from ${session.customer_details && session.customer_details.email || 'donor'} , new total: $${next}`);
  }

  res.json({ received: true });
});

// JSON parser for everything else (must come AFTER the raw webhook handler)
app.use(express.json());

// ── GET CURRENT TOTAL ──
app.get('/api/total', (req, res) => {
  res.json({ total: readTotal(), goal: 50000 });
});

// ── CREATE CHECKOUT SESSION ──
app.post('/api/checkout', async (req, res) => {
  try {
    const amount = parseFloat(req.body.amount);
    if (!amount || amount < 1) return res.status(400).json({ error: 'Invalid amount' });

    const siteOrigin = process.env.SITE_ORIGIN || 'http://localhost:8080';

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: 'Donation to The Levani Foundation',
            description: 'Free Bibles and meals for those in need. Not tax-deductible.',
          },
          unit_amount: Math.round(amount * 100),
        },
        quantity: 1,
      }],
      success_url: `${siteOrigin}/thank-you.html`,
      cancel_url: `${siteOrigin}/fundraiser.html`,
      submit_type: 'donate',
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Health check
app.get('/', (req, res) => res.send('Levani Foundation donation backend is running.'));

app.listen(PORT, () => console.log(`✓ Server running on port ${PORT}`));

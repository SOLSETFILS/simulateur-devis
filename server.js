/*
 * L'Atelier des Sols & Fils — serveur du simulateur de devis.
 *
 * - Sert la page du simulateur (dossier /public).
 * - Reçoit les demandes du formulaire (POST /api/lead) et les envoie
 *   par e-mail à MAIL_TO (la boîte de Thomas), avec le client en reply-to.
 * - Envoie, si une adresse est fournie, un accusé de réception au client.
 *
 * Aucun secret n'est écrit dans le code : tout passe par les variables
 * d'environnement (voir .env.example). Sur Clever Cloud, elles se règlent
 * dans l'onglet « Variables d'environnement ».
 */
"use strict";

const express = require("express");
const nodemailer = require("nodemailer");
const path = require("path");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

// --- Configuration e-mail (variables d'environnement) ---
const {
  SMTP_HOST = "smtp.gmail.com",
  SMTP_PORT = "465",
  SMTP_USER,            // ex. solsetfils@gmail.com
  SMTP_PASS,            // mot de passe d'application Gmail (jamais le vrai mot de passe)
  MAIL_TO = "solsetfils@gmail.com",
  MAIL_FROM_NAME = "Simulateur - Atelier des Sols & Fils",
  PORT = "8080",
} = process.env;

let transporter = null;
if (SMTP_HOST === "json") {
  // Mode test : n'envoie rien, sérialise seulement le message (pour les essais locaux).
  transporter = nodemailer.createTransport({ jsonTransport: true });
} else if (SMTP_USER && SMTP_PASS) {
  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT),
    secure: Number(SMTP_PORT) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
} else {
  console.warn("[config] SMTP_USER / SMTP_PASS manquants : l'envoi d'e-mail est désactivé tant qu'ils ne sont pas réglés.");
}

// --- Petit garde-fou anti-abus : limite par IP ---
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const win = 60 * 1000, max = 5;
  const a = (hits.get(ip) || []).filter((t) => now - t < win);
  a.push(now);
  hits.set(ip, a);
  if (hits.size > 5000) hits.clear();
  return a.length > max;
}

const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isMail = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

app.get("/api/health", (req, res) => res.json({ ok: true, mail: Boolean(transporter) }));

app.post("/api/lead", async (req, res) => {
  try {
    const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").toString().split(",")[0].trim();
    if (rateLimited(ip)) return res.status(429).json({ ok: false, error: "Trop de demandes, réessayez dans une minute." });

    const b = req.body || {};
    if (clean(b.website, 100)) return res.json({ ok: true }); // honeypot : robot, on fait semblant d'accepter

    const nom = clean(b.nom, 120);
    const tel = clean(b.tel, 40);
    const ville = clean(b.ville, 120);
    const mail = clean(b.mail, 160);
    const presta = clean(b.presta, 120);
    const produit = clean(b.produit, 200);
    const m2 = clean(b.m2, 20);
    const opts = clean(b.opts, 300);
    const prix = clean(b.prix, 40);
    const precisions = clean(b.precisions, 2000);

    if (!nom || !/\d{6,}/.test(tel.replace(/\D/g, "")) || !ville) {
      return res.status(400).json({ ok: false, error: "Merci d'indiquer votre nom, un téléphone valide et la ville." });
    }
    if (!transporter) {
      return res.status(503).json({ ok: false, error: "Service d'envoi non configuré." });
    }

    const lignes = [
      ["Travaux", presta],
      ["Revêtement", produit],
      ["Surface", m2 ? m2 + " m²" : ""],
      ["Options", opts || "aucune"],
      ["Estimation affichée", prix],
      ["Nom", nom],
      ["Téléphone", tel],
      ["E-mail", mail || "(non communiqué)"],
      ["Ville du chantier", ville],
      ["Précisions", precisions || "—"],
    ];
    const textBody = "Nouvelle demande de devis via le simulateur :\n\n" +
      lignes.map(([k, v]) => `• ${k} : ${v}`).join("\n");
    const htmlBody =
      `<h2 style="font-family:Arial,sans-serif;color:#222323">Nouvelle demande de devis</h2>` +
      `<table style="font-family:Arial,sans-serif;font-size:15px;border-collapse:collapse">` +
      lignes.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#6f6257"><b>${esc(k)}</b></td><td style="padding:4px 0">${esc(v)}</td></tr>`).join("") +
      `</table>`;

    // 1) Mail vers Thomas
    await transporter.sendMail({
      from: `"${MAIL_FROM_NAME}" <${SMTP_USER}>`,
      to: MAIL_TO,
      replyTo: isMail(mail) ? `${nom} <${mail}>` : undefined,
      subject: `Demande de devis en ligne – ${nom} (${ville})`,
      text: textBody,
      html: htmlBody,
    });

    // 2) Accusé de réception au client (si e-mail fourni)
    if (isMail(mail)) {
      await transporter.sendMail({
        from: `"L'Atelier des Sols & Fils" <${SMTP_USER}>`,
        to: mail,
        subject: "Nous avons bien reçu votre demande – L'Atelier des Sols & Fils",
        text:
          `Bonjour ${nom},\n\nMerci pour votre demande via notre simulateur.\n` +
          `Estimation indiquée : ${prix} (${presta}, ${m2} m²).\n\n` +
          `Nous vous rappelons sous 48 h au ${tel} pour un devis gratuit et sur mesure.\n\n` +
          `L'Atelier des Sols & Fils\n07 88 35 54 24 – solsetfils@gmail.com`,
      });
    }

    res.json({ ok: true });
  } catch (e) {
    console.error("[lead] erreur:", e && e.message);
    res.status(500).json({ ok: false, error: "Envoi impossible pour le moment." });
  }
});

app.listen(Number(PORT), () => console.log(`Serveur démarré sur le port ${PORT}`));

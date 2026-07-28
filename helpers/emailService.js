require('dotenv').config();
const nodemailer = require("nodemailer");

// ── Transporter ────────────────────────────────────────────────────────────
function createTransporter() {
  return nodemailer.createTransport({
    host:              process.env.SMTP_HOST   || "smtp.gmail.com",
    port:              parseInt(process.env.SMTP_PORT || "465"),
    secure:            process.env.SMTP_SECURE === "true", // true for 465, false for 587
    connectionTimeout: 10000,
    greetingTimeout:   10000,
    socketTimeout:     10000,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

// ── Verify SMTP connection on server startup ───────────────────────────────
// This logs the exact error so you can see it in Render's log dashboard
async function verifySmtpConnection() {
  try {
    const transporter = createTransporter();
    await transporter.verify();
    console.log(`✅ SMTP ready — ${process.env.SMTP_HOST}:${process.env.SMTP_PORT} (secure=${process.env.SMTP_SECURE})`);
  } catch (err) {
    console.error(`❌ SMTP connection FAILED — ${err.message}`);
    console.error(`   Host: ${process.env.SMTP_HOST}, Port: ${process.env.SMTP_PORT}, Secure: ${process.env.SMTP_SECURE}, User: ${process.env.SMTP_USER}`);
  }
}

verifySmtpConnection();

// ── OTP email template ─────────────────────────────────────────────────────
function otpEmailHtml(otp, userName) {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Verify your email</title>
</head>
<body style="margin:0;padding:0;background:#f4f6fb;font-family:'Segoe UI',Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6fb;padding:40px 0;">
    <tr>
      <td align="center">
        <table width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08);">

          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#1e3a5f,#2563eb);padding:36px 40px;text-align:center;">
              <h1 style="color:#ffffff;margin:0;font-size:24px;font-weight:700;letter-spacing:-.5px;">MarketPlace</h1>
              <p style="color:rgba(255,255,255,.75);margin:6px 0 0;font-size:13px;">Ethiopia's #1 Multi-Vendor Marketplace</p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:40px 40px 32px;">
              <p style="margin:0 0 8px;font-size:15px;color:#374151;">Hi <strong>${userName || "there"}</strong>,</p>
              <p style="margin:0 0 28px;font-size:15px;color:#6b7280;line-height:1.6;">
                Use the code below to verify your email address. It expires in <strong>10 minutes</strong>.
              </p>

              <!-- OTP box -->
              <div style="background:#f0f4ff;border:2px dashed #2563eb;border-radius:12px;padding:28px;text-align:center;margin-bottom:28px;">
                <p style="margin:0 0 6px;font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Verification Code</p>
                <p style="margin:0;font-size:42px;font-weight:800;letter-spacing:12px;color:#1e3a5f;font-family:'Courier New',monospace;">${otp}</p>
              </div>

              <p style="margin:0;font-size:13px;color:#9ca3af;line-height:1.6;">
                If you didn't create an account, you can safely ignore this email.<br/>
                Never share this code with anyone.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background:#f9fafb;border-top:1px solid #f0f0f0;padding:20px 40px;text-align:center;">
              <p style="margin:0;font-size:12px;color:#9ca3af;">
                © ${new Date().getFullYear()} MarketPlace. All rights reserved.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ── Send OTP ────────────────────────────────────────────────────────────────
async function sendOtpEmail(to, otp, userName) {
  const transporter = createTransporter();
  await transporter.sendMail({
    from:    `"MarketPlace" <${process.env.SMTP_USER}>`,
    to,
    subject: `${otp} is your MarketPlace verification code`,
    html:    otpEmailHtml(otp, userName),
  });
}

module.exports = { sendOtpEmail };

// ── Vendor welcome email template ──────────────────────────────────────────
function vendorWelcomeHtml(userName, email, tempPassword, storeName, loginUrl) {
  return `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/></head>
<body style="margin:0;padding:0;background:#f4f6fb;font-family:'Segoe UI',Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6fb;padding:40px 0;">
    <tr><td align="center">
      <table width="520" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08);">
        <tr>
          <td style="background:linear-gradient(135deg,#065f46,#059669);padding:36px 40px;text-align:center;">
            <h1 style="color:#fff;margin:0;font-size:24px;font-weight:700;">🎉 Welcome to MarketPlace!</h1>
            <p style="color:rgba(255,255,255,.8);margin:8px 0 0;font-size:14px;">Your seller account is ready</p>
          </td>
        </tr>
        <tr>
          <td style="padding:40px;">
            <p style="margin:0 0 20px;font-size:15px;color:#374151;">Hi <strong>${userName}</strong>,</p>
            <p style="margin:0 0 28px;font-size:14px;color:#6b7280;line-height:1.6;">
              Your seller account has been created by the MarketPlace team. You can now start listing your products and growing your business.
            </p>

            <!-- Credentials box -->
            <div style="background:#f0fdf4;border:1.5px solid #6ee7b7;border-radius:12px;padding:24px;margin-bottom:28px;">
              <p style="margin:0 0 14px;font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:1px;font-weight:700;">Your Login Credentials</p>
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#374151;width:110px;font-weight:600;">Store Name</td>
                  <td style="padding:6px 0;font-size:13px;color:#065f46;font-weight:700;">${storeName}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#374151;font-weight:600;">Email</td>
                  <td style="padding:6px 0;font-size:13px;color:#065f46;font-weight:700;">${email}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#374151;font-weight:600;">Password</td>
                  <td style="padding:6px 0;font-size:14px;color:#065f46;font-weight:800;font-family:'Courier New',monospace;">${tempPassword}</td>
                </tr>
              </table>
            </div>

            <div style="background:#fef9c3;border:1px solid #fde047;border-radius:8px;padding:14px;margin-bottom:28px;">
              <p style="margin:0;font-size:13px;color:#713f12;">
                ⚠️ <strong>Change your password</strong> immediately after your first login for security.
              </p>
            </div>

            <a href="${loginUrl}" style="display:inline-block;background:#059669;color:#fff;text-decoration:none;padding:14px 32px;border-radius:10px;font-weight:700;font-size:14px;">
              Go to Seller Dashboard →
            </a>

            <p style="margin:28px 0 0;font-size:13px;color:#9ca3af;">
              If you have any questions, reply to this email or contact our support team.
            </p>
          </td>
        </tr>
        <tr>
          <td style="background:#f9fafb;border-top:1px solid #f0f0f0;padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#9ca3af;">© ${new Date().getFullYear()} MarketPlace. All rights reserved.</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

async function sendVendorWelcomeEmail(to, userName, tempPassword, storeName, loginUrl) {
  const transporter = createTransporter();
  await transporter.sendMail({
    from:    `"MarketPlace" <${process.env.SMTP_USER}>`,
    to,
    subject: `Welcome to MarketPlace — Your seller account is ready`,
    html:    vendorWelcomeHtml(userName, to, tempPassword, storeName, loginUrl),
  });
}

module.exports = { sendOtpEmail, sendVendorWelcomeEmail };

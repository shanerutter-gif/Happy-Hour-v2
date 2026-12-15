// Email Builder output, server-side — a copy of ebRender() and ebGenerateMjml()
// from admin.html (the Email Builder tab), changed only to read a saved
// template payload ({ version, fields: { 'eb-*': value }, sections: [...] })
// instead of the page's inputs. tests/admin-mcp-drafts.test.mjs runs the
// admin.html originals side by side and fails if the two ever drift: when you
// change the builder's output in admin.html, change it here too.
//
// Payload shape = what the builder's "Save as template" stores in
// public.email_templates.payload, so a template saved here opens in the
// builder with Load.

export function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
export function escHtmlMultiline(s) {
  return escHtml(String(s ?? '')).replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');
}

// Mirrors `document.getElementById(id)?.value || def`.
function fv(fields, id, def) {
  const v = fields[id];
  return (v === undefined || v === null || v === '') ? def : String(v);
}

// The builder's input ids, in its own order (EB_FIELD_IDS in admin.html).
export const EB_FIELD_IDS = [
  'eb-subject', 'eb-preview', 'eb-badge',
  'eb-logo-url', 'eb-logo-height', 'eb-logo-width',
  'eb-hero-eyebrow', 'eb-hero-headline', 'eb-hero-body', 'eb-hero-img',
  'eb-cta-headline', 'eb-cta-btn', 'eb-cta-url',
  'eb-footer-text', 'eb-footer-company', 'eb-footer-tagline',
];

export function buildEmailPreviewHtml(payload) {
    const fields = (payload && payload.fields) || {};
    const sections = (payload && Array.isArray(payload.sections)) ? payload.sections : [];
    const badge = fv(fields, 'eb-badge', '');
    const logoUrl = fv(fields, 'eb-logo-url', '');
    const logoHeight = fv(fields, 'eb-logo-height', '28');
    const logoWidth = fv(fields, 'eb-logo-width', '65');
    const heroEyebrow = fv(fields, 'eb-hero-eyebrow', '');
    const heroHeadline = fv(fields, 'eb-hero-headline', '');
    const heroBody = fv(fields, 'eb-hero-body', '');
    const heroImg = fv(fields, 'eb-hero-img', '');
    const ctaHeadline = fv(fields, 'eb-cta-headline', '');
    const ctaBtn = fv(fields, 'eb-cta-btn', '');
    const ctaUrl = fv(fields, 'eb-cta-url', '');
    const footerText = fv(fields, 'eb-footer-text', '');
    const footerCompany = fv(fields, 'eb-footer-company', '');
    const footerTagline = fv(fields, 'eb-footer-tagline', '');

    const logoHtml = logoUrl
      ? `<img src="${escHtml(logoUrl)}" alt="Spotd" width="${escHtml(logoWidth)}" height="${escHtml(logoHeight)}" style="width:${escHtml(logoWidth)}px;height:${escHtml(logoHeight)}px;display:block;border:0;outline:none;text-decoration:none">`
      : `<span style="font-size:24px;font-weight:700;color:#FF6B4A;font-family:'DM Sans',Arial,sans-serif">Spot'd</span>`;

    const heroImgHtml = heroImg
      ? `<img src="${escHtml(heroImg)}" alt="" style="width:100%;border-radius:8px;margin-top:20px;display:block">`
      : '';

    const sectionsHtml = sections.map((s, i) => {
      const bg = i % 2 === 0 ? '#FFF0EC' : '#FFFCF8';
      const secImgHtml = s.imageUrl
        ? `<img src="${escHtml(s.imageUrl)}" alt="" style="width:100%;border-radius:8px;margin-bottom:12px;display:block">`
        : '';
      return `<div style="background:${bg};padding:28px 40px">
        ${secImgHtml}
        <div style="font-size:11px;font-weight:700;color:#E8943A;text-transform:uppercase;letter-spacing:1.2px;margin-bottom:6px;font-family:'DM Sans',Arial,sans-serif">${escHtml(s.label)}</div>
        <div style="font-size:22px;font-weight:700;color:#2A1F14;margin-bottom:4px;font-family:'DM Sans',Arial,sans-serif">${escHtml(s.title)}</div>
        <div style="font-size:13px;color:#9E8E7E;margin-bottom:12px;font-family:'DM Sans',Arial,sans-serif">${escHtml(s.meta)}</div>
        ${s.body ? `<div style="font-size:15px;line-height:24px;color:#5A4A3A;margin-bottom:8px;font-family:'DM Sans',Arial,sans-serif">${escHtmlMultiline(s.body)}</div>` : ''}
        ${s.deal1 ? `<div style="font-size:15px;color:#5A4A3A;line-height:24px;font-family:'DM Sans',Arial,sans-serif">${s.emoji1 || ''} ${escHtml(s.deal1)}</div>` : ''}
        ${s.deal2 ? `<div style="font-size:15px;color:#5A4A3A;line-height:24px;margin-top:2px;font-family:'DM Sans',Arial,sans-serif">${s.emoji2 || ''} ${escHtml(s.deal2)}</div>` : ''}
      </div>`;
    }).join('');

    const html = `
      <div style="background:#2A1F14;padding:20px 32px;display:flex;justify-content:space-between;align-items:center">
        <div>${logoHtml}</div>
        <div style="font-size:12px;color:#9E8E7E;font-family:'DM Sans',Arial,sans-serif">${escHtml(badge)}</div>
      </div>
      <div style="background:#FFFCF8;padding:48px 40px 32px">
        <div style="font-size:12px;font-weight:700;color:#FF6B4A;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:12px;font-family:'DM Sans',Arial,sans-serif">${escHtml(heroEyebrow)}</div>
        <div style="font-size:36px;line-height:44px;font-weight:700;color:#2A1F14;margin-bottom:20px;font-family:'DM Sans',Arial,sans-serif">${escHtml(heroHeadline)}</div>
        <div style="font-size:16px;line-height:26px;color:#5A4A3A;font-family:'DM Sans',Arial,sans-serif">${escHtmlMultiline(heroBody)}</div>
        ${heroImgHtml}
      </div>
      ${sectionsHtml}
      <div style="background:#2A1F14;padding:40px;text-align:center">
        <div style="font-size:18px;line-height:28px;font-weight:700;color:#fff;margin-bottom:20px;font-family:'DM Sans',Arial,sans-serif">${escHtml(ctaHeadline)}</div>
        <a href="${escHtml(ctaUrl)}" style="display:inline-block;background:#FF6B4A;color:#fff;padding:16px 40px;border-radius:60px;font-size:15px;font-weight:700;text-decoration:none;font-family:'DM Sans',Arial,sans-serif">${escHtml(ctaBtn)}</a>
      </div>
      <div style="background:#EDE7DD;padding:24px 32px;text-align:center">
        <div style="font-size:12px;color:#9E8E7E;line-height:18px;margin-bottom:8px;font-family:'DM Sans',Arial,sans-serif">${escHtml(footerText)}<br>${escHtml(footerCompany)} &bull; <a href="#" style="color:#9E8E7E;text-decoration:underline">Unsubscribe</a></div>
        <div style="font-size:11px;color:#BDB0A4;font-family:'DM Sans',Arial,sans-serif">&copy; 2026 Spotd Inc. ${escHtml(footerTagline)}</div>
      </div>
    `;
    return html;
}

export function buildEmailMjml(payload) {
    const fields = (payload && payload.fields) || {};
    const sections = (payload && Array.isArray(payload.sections)) ? payload.sections : [];
    const subject = fv(fields, 'eb-subject', '');
    const preview = fv(fields, 'eb-preview', '');
    const badge = fv(fields, 'eb-badge', '');
    const logoUrl = fv(fields, 'eb-logo-url', '');
    const logoHeight = fv(fields, 'eb-logo-height', '28');
    const logoWidth = fv(fields, 'eb-logo-width', '65');
    const heroEyebrow = fv(fields, 'eb-hero-eyebrow', '');
    const heroHeadline = fv(fields, 'eb-hero-headline', '');
    const heroBody = fv(fields, 'eb-hero-body', '');
    const heroImg = fv(fields, 'eb-hero-img', '');
    const ctaHeadline = fv(fields, 'eb-cta-headline', '');
    const ctaBtn = fv(fields, 'eb-cta-btn', '');
    const ctaUrl = fv(fields, 'eb-cta-url', '');
    const footerText = fv(fields, 'eb-footer-text', '');
    const footerCompany = fv(fields, 'eb-footer-company', '');
    const footerTagline = fv(fields, 'eb-footer-tagline', '');

    const logoMjml = logoUrl
      ? `<mj-image align="left" src="${escHtml(logoUrl)}" alt="Spotd" width="${escHtml(logoWidth)}px" height="${escHtml(logoHeight)}px" padding="0" css-class="logo"></mj-image>`
      : `<mj-text align="left" font-size="24px" font-weight="700" color="#FF6B4A" padding="0">
          <span style="mso-line-height-rule:exactly;font-size:24px;font-family:'DM Sans',Arial,sans-serif;font-weight:700;color:#FF6B4A;">Spot'd</span>
        </mj-text>`;

    const heroImgMjml = heroImg
      ? `\n        <mj-image src="${escHtml(heroImg)}" alt="" width="520px" border-radius="8px" padding-top="20px" padding-bottom="0" padding-left="0" padding-right="0"></mj-image>`
      : '';

    const sectionsMjml = sections.map((s, i) => {
      const bg = i % 2 === 0 ? '#FFF0EC' : '#FFFCF8';
      let mjml = `
    <!-- ${escHtml(s.label)} -->
    <mj-section background-color="${bg}" padding="28px 40px">
      <mj-column>`;
      if (s.imageUrl) mjml += `
        <mj-image src="${escHtml(s.imageUrl)}" alt="" width="520px" border-radius="8px" padding-bottom="12px" padding-top="0" padding-left="0" padding-right="0"></mj-image>`;
      mjml += `
        <mj-text align="left" font-size="11px" font-weight="700" color="#E8943A" padding-bottom="6px" padding-top="0" padding-left="0" padding-right="0">
          <span style="mso-line-height-rule:exactly;font-size:11px;font-family:'DM Sans',Arial,sans-serif;font-weight:700;color:#E8943A;text-transform:uppercase;letter-spacing:1.2px;">${escHtml(s.label)}</span>
        </mj-text>
        <mj-text align="left" font-size="22px" font-weight="700" color="#2A1F14" padding-bottom="4px" padding-top="0" padding-left="0" padding-right="0">
          <span style="mso-line-height-rule:exactly;font-size:22px;font-family:'DM Sans',Arial,sans-serif;font-weight:700;color:#2A1F14;">${escHtml(s.title)}</span>
        </mj-text>
        <mj-text align="left" font-size="13px" color="#9E8E7E" padding-bottom="12px" padding-top="0" padding-left="0" padding-right="0">
          <span style="mso-line-height-rule:exactly;font-size:13px;font-family:'DM Sans',Arial,sans-serif;color:#9E8E7E;">${escHtml(s.meta)}</span>
        </mj-text>`;
      if (s.body) mjml += `
        <mj-text align="left" font-size="15px" line-height="24px" color="#5A4A3A" padding-bottom="8px" padding-top="0" padding-left="0" padding-right="0">
          <span style="mso-line-height-rule:exactly;font-size:15px;line-height:24px;font-family:'DM Sans',Arial,sans-serif;color:#5A4A3A;">${escHtmlMultiline(s.body)}</span>
        </mj-text>`;
      if (s.deal1) mjml += `
        <mj-text align="left" font-size="15px" line-height="24px" color="#5A4A3A" padding="0">
          <span style="mso-line-height-rule:exactly;font-size:15px;line-height:24px;font-family:'DM Sans',Arial,sans-serif;color:#5A4A3A;">${s.emoji1 || ''} ${escHtml(s.deal1)}</span>
        </mj-text>`;
      if (s.deal2) mjml += `
        <mj-text align="left" font-size="15px" line-height="24px" color="#5A4A3A" padding-top="2px" padding-bottom="0" padding-left="0" padding-right="0">
          <span style="mso-line-height-rule:exactly;font-size:15px;line-height:24px;font-family:'DM Sans',Arial,sans-serif;color:#5A4A3A;">${s.emoji2 || ''} ${escHtml(s.deal2)}</span>
        </mj-text>`;
      mjml += `
      </mj-column>
    </mj-section>`;
      return mjml;
    }).join('\n');

    return `<mjml lang="en">
  <mj-head>
    <mj-title>${escHtml(subject)}</mj-title>
    <mj-preview>${escHtml(preview)}</mj-preview>
    <mj-font name="DM Sans" href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&display=swap"></mj-font>
    <mj-style>
      u + .emailify a, #MessageViewBody a, a[x-apple-data-detectors] {
        color: inherit !important; text-decoration: none !important;
        font-size: inherit !important; font-family: inherit !important;
        font-weight: inherit !important; line-height: inherit !important;
      }
      span.MsoHyperlink { mso-style-priority:99; color:inherit; }
      @media only screen and (max-width:599px) {
        .emailify { height:100% !important; margin:0 !important; padding:0 !important; width:100% !important; }
        .hero-text { font-size:30px!important; line-height:38px!important; }
      }
    </mj-style>
    <mj-attributes>
      <mj-all font-family="'DM Sans', Arial, sans-serif"></mj-all>
      <mj-text font-size="16px" line-height="26px" color="#2A1F14"></mj-text>
    </mj-attributes>
    <mj-breakpoint width="599px"></mj-breakpoint>
    <mj-raw>
      <meta name="color-scheme" content="light">
      <meta name="supported-color-schemes" content="light">
    </mj-raw>
  </mj-head>

  <mj-body background-color="#EDE7DD" width="600px" css-class="emailify">

    <!-- Logo bar -->
    <mj-section background-color="#2A1F14" padding="20px 32px">
      <mj-column>
        ${logoMjml}
      </mj-column>
      <mj-column>
        <mj-text align="right" font-size="12px" color="#9E8E7E" padding="0">
          <span style="mso-line-height-rule:exactly;font-size:12px;font-family:'DM Sans',Arial,sans-serif;color:#9E8E7E;">${escHtml(badge)}</span>
        </mj-text>
      </mj-column>
    </mj-section>

    <!-- Hero -->
    <mj-section background-color="#FFFCF8" padding="48px 40px 32px">
      <mj-column>
        <mj-text align="left" font-size="12px" font-weight="700" color="#FF6B4A" padding-bottom="12px" padding-top="0" padding-left="0" padding-right="0">
          <span style="mso-line-height-rule:exactly;font-size:12px;font-family:'DM Sans',Arial,sans-serif;font-weight:700;color:#FF6B4A;text-transform:uppercase;letter-spacing:1.5px;">${escHtml(heroEyebrow)}</span>
        </mj-text>
        <mj-text align="left" css-class="hero-text" font-size="40px" line-height="48px" font-weight="700" color="#2A1F14" padding-bottom="20px" padding-top="0" padding-left="0" padding-right="0">
          <span style="mso-line-height-rule:exactly;font-size:40px;line-height:48px;font-family:'DM Sans',Arial,sans-serif;font-weight:700;color:#2A1F14;">${escHtml(heroHeadline)}</span>
        </mj-text>
        <mj-text align="left" font-size="16px" line-height="26px" color="#5A4A3A" padding="0">
          <span style="mso-line-height-rule:exactly;font-size:16px;line-height:26px;font-family:'DM Sans',Arial,sans-serif;color:#5A4A3A;">${escHtmlMultiline(heroBody)}</span>
        </mj-text>${heroImgMjml}
      </mj-column>
    </mj-section>
${sectionsMjml}

    <!-- CTA -->
    <mj-section background-color="#2A1F14" padding="40px">
      <mj-column>
        <mj-text align="center" font-size="18px" line-height="28px" font-weight="700" color="#FFFFFF" padding-bottom="20px" padding-top="0" padding-left="0" padding-right="0">
          <span style="mso-line-height-rule:exactly;font-size:18px;line-height:28px;font-family:'DM Sans',Arial,sans-serif;font-weight:700;color:#FFFFFF;">${escHtml(ctaHeadline)}</span>
        </mj-text>
        <mj-button align="center" background-color="#FF6B4A" color="#FFFFFF" border-radius="60px" font-size="15px" font-weight="700" inner-padding="16px 40px" href="${escHtml(ctaUrl)}" padding="0">
          <span style="mso-line-height-rule:exactly;font-size:15px;font-family:'DM Sans',Arial,sans-serif;font-weight:700;color:#FFFFFF;">${escHtml(ctaBtn)}</span>
        </mj-button>
      </mj-column>
    </mj-section>

    <!-- Footer -->
    <mj-section background-color="#EDE7DD" padding="24px 32px">
      <mj-column>
        <mj-text align="center" font-size="12px" line-height="18px" color="#9E8E7E" padding-bottom="8px" padding-top="0" padding-left="0" padding-right="0">
          <span style="mso-line-height-rule:exactly;font-size:12px;line-height:18px;font-family:'DM Sans',Arial,sans-serif;color:#9E8E7E;">${escHtml(footerText)}<br>${escHtml(footerCompany)} &bull; <a href="{unsubscribe_link}" style="color:#9E8E7E;text-decoration:underline;">Unsubscribe</a></span>
        </mj-text>
        <mj-text align="center" font-size="11px" color="#BDB0A4" padding="0">
          <span style="mso-line-height-rule:exactly;font-size:11px;font-family:'DM Sans',Arial,sans-serif;color:#BDB0A4;">&copy; 2026 Spotd Inc. ${escHtml(footerTagline)}</span>
        </mj-text>
      </mj-column>
    </mj-section>

  </mj-body>
</mjml>`;
}

// The builder's starting values (the input value="" attributes and the
// default sections in admin.html). Used when an email is drafted without a
// base template. The test checks these against admin.html.
export const EB_DEFAULT_FIELDS = {
  'eb-subject': "3 deals you haven't tried yet",
  'eb-preview': "Today's happy hour picks — fresh deals, new spots, zero effort.",
  'eb-badge': 'Daily Deals',
  'eb-logo-url': 'https://opcskuzbdfrlnyhraysk.supabase.co/storage/v1/object/public/spotd-content/brand/spotd-logo.png',
  'eb-logo-height': '28',
  'eb-logo-width': '65',
  'eb-hero-eyebrow': '{{date_formatted}}',
  'eb-hero-headline': "3 deals you haven't tried yet.",
  'eb-hero-body': 'Every day we surface 3 happy hour spots from the Spotd database. New picks, zero effort from you.',
  'eb-hero-img': '',
  'eb-cta-headline': 'See all deals on the map. Find your spot tonight.',
  'eb-cta-btn': 'Open Spotd',
  'eb-cta-url': 'https://spotd.biz',
  'eb-footer-text': "You're receiving this because you signed up for Spotd.",
  'eb-footer-company': 'Spotd · San Diego, CA',
  'eb-footer-tagline': '3 fresh deals, every single day.',
};

export const EB_DEFAULT_SECTIONS = [1, 2, 3].map(n => ({
  label: `Spot #${n}`,
  title: `{{venue${n}_name}}`,
  meta: `{{venue${n}_neighborhood}} · {{venue${n}_city}} · {{venue${n}_hours}}`,
  body: '',
  imageUrl: '',
  emoji1: '🍺',
  deal1: `{{venue${n}_deal1}}`,
  emoji2: '🍴',
  deal2: `{{venue${n}_deal2}}`,
}));

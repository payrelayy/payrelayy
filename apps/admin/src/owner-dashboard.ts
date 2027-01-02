import {
  OWNER_CONTROL_DATABASE_TARGETS,
  type OwnerControlRuntimeConfig,
} from '@fetanagent/config/owner-control';

const OWNER_DASHBOARD_SUPABASE_ORIGINS = {
  production: OWNER_CONTROL_DATABASE_TARGETS.production.supabaseUrl,
} as const;

export const OWNER_CONTROL_GROUPS = [
  {
    title: 'Review and decide',
    controls: [
      {
        label: 'Submitted payments',
        description:
          'Approve a verified payment, then immediately credit its Player ID in KemerBet.',
        effect: 'Payment decision',
        view: 'submitted',
        section: 'receiver-sms-old-title',
      },
      {
        label: 'CBE Bank manually credited',
        description: 'Record a never-submitted FT after crediting the customer outside FetanAgent.',
        effect: 'Reserves one FT',
        view: 'submitted',
        section: 'cbe-bank-manual-title',
      },
      {
        label: 'TeleBirr payment alerts',
        description: 'Inspect payments that need a closer look before making a decision.',
        effect: 'Review only',
        view: 'submitted',
        section: 'telebirr-fast-alert-title',
      },
      {
        label: 'Received payment SMS',
        description:
          'See incoming SMS and payment status. Mark a linked case manually credited only after crediting the Player outside FetanAgent.',
        effect: 'Can record manual credit',
        view: 'sms',
        section: 'receiver-sms-inbox-title',
      },
      {
        label: 'Receiver-change cases',
        description:
          'Inspect payments fenced because the receiving wallet changed during an instruction.',
        effect: 'Review only',
        view: 'sms',
        section: 'receiver-change-review-title',
      },
      {
        label: 'Player ID requests',
        description:
          'Record whether a submitted KemerBet ID was found after an independent lookup.',
        effect: 'Player decision',
        view: 'players',
        section: 'player-review-title',
      },
      {
        label: 'Player ownership',
        description:
          'Confirm or revoke the link between a customer and a Player ID after checking ownership.',
        effect: 'Player decision',
        view: 'players',
        section: 'player-association-title',
      },
      {
        label: 'Deposit eligibility',
        description:
          'Approve or revoke whether a verified Player can make future deposit requests.',
        effect: 'Affects future deposits',
        view: 'players',
        section: 'player-eligibility-title',
      },
      {
        label: 'Bot users',
        description:
          'Find a customer by Telegram ID and see their saved Player ID and confirmed automatic credits.',
        effect: 'Read only',
        view: 'users',
        section: 'owner-users-title',
      },
      {
        label: 'Referral rewards',
        description:
          'Review reward credit requests and change the reward for future qualified invites.',
        effect: 'Manual reward decisions',
        view: 'referrals',
        section: 'owner-referrals-title',
      },
    ],
  },
  {
    title: 'Payment and customer settings',
    controls: [
      {
        label: 'Payment methods',
        description: 'Check TeleBirr, CBE Birr, and CBE Bank and control each method.',
        effect: 'Affects new deposits',
        view: 'methods',
        section: 'payment-methods-title',
      },
      {
        label: 'Change a receiver',
        description: 'Review and update the destination account customers are instructed to pay.',
        effect: 'Changes payment destination',
        view: 'methods',
        section: 'receiver-title',
      },
      {
        label: 'Routine processing',
        description: 'Review, save, or stop the persistent TeleBirr processing policy.',
        effect: 'Can resume or stop processing',
        view: 'system',
        section: 'routine-processing-title',
      },
      {
        label: 'KemerBet automatic sign-in',
        description: 'Update the agent sign-in used by the paired Companion.',
        effect: 'Changes Companion sign-in',
        view: 'system',
        section: 'kemerbet-signin-title',
      },
      {
        label: 'Customer support contact',
        description: 'Set or remove the Telegram contact shown to customers.',
        effect: 'Changes public contact',
        view: 'system',
        section: 'support-contact-title',
      },
      {
        label: 'Manual withdrawal contact',
        description: 'Choose who customers reach when they tap Withdraw in Telegram.',
        effect: 'Changes public contact',
        view: 'system',
        section: 'withdrawal-contact-title',
      },
      {
        label: 'Play destination',
        description: 'Set the website opened by Play for the selected platform.',
        effect: 'Changes customer link',
        view: 'system',
        section: 'platform-play-title',
      },
    ],
  },
  {
    title: 'Devices and recovery',
    controls: [
      {
        label: 'Receiver phone setup and recovery',
        description: 'Pair, inspect, or revoke an Android phone used for routine payment evidence.',
        effect: 'Device setup',
        view: 'system',
        section: 'routine-processing-title',
        focus: 'routine-phone-pairing-title',
      },
      {
        label: 'Windows Companion connection',
        description: 'Check its last authenticated check-in and find setup guidance.',
        effect: 'Connection check',
        view: 'advanced',
        section: 'kemerbet-companion-title',
        focus: 'companion-connection-title',
      },
      {
        label: 'Windows Companion pairing',
        description: 'Download the Companion or create a one-use pairing package.',
        effect: 'No-money setup',
        view: 'advanced',
        section: 'kemerbet-companion-title',
        focus: 'companion-device-pairing-title',
      },
      {
        label: 'KemerBet lookup profile',
        description: 'Prepare or rotate the server-side profile used for signed read-only lookups.',
        effect: 'No-money setup',
        view: 'advanced',
        section: 'kemerbet-companion-title',
        focus: 'kemerbet-agent-title',
      },
      {
        label: 'Run read-only Player lookups',
        description: 'Issue the signed exact-five lookup to a paired Companion.',
        effect: 'No money moves',
        view: 'advanced',
        section: 'kemerbet-companion-title',
        focus: 'companion-lookup-title',
      },
    ],
  },
  {
    title: 'Pilot and diagnostic controls',
    controls: [
      {
        label: 'Execution readiness',
        description: 'Inspect the private pilot prerequisites without activating execution.',
        effect: 'Read only',
        view: 'advanced',
        section: 'execution-readiness-title',
      },
      {
        label: 'One-deposit approvals',
        description: 'Review verified deposits awaiting a one-time execution approval.',
        effect: 'Can authorize one deposit',
        view: 'advanced',
        section: 'execution-approvals-title',
      },
      {
        label: 'KemerBet readiness cohort',
        description: 'Prepare the exact-five Player cohort for a no-transfer readiness check.',
        effect: 'No money moves',
        view: 'advanced',
        section: 'kemerbet-readiness-cohort-title',
      },
      {
        label: 'TeleBirr pilot',
        description: 'Prepare or arm the fixed five-Player dry run, or apply its emergency stop.',
        effect: 'Pilot setup / emergency stop',
        view: 'advanced',
        section: 'pilot-title',
      },
      {
        label: 'Pilot phone pairing',
        description: 'Create a one-use pairing package for the dedicated pilot verifier phone.',
        effect: 'Device setup',
        view: 'advanced',
        section: 'pilot-title',
        focus: 'telebirr-device-pairing-title',
      },
      {
        label: 'Dry-run deposit intake',
        description: 'Inspect customer-entered CBE Birr intents and advisory assessments.',
        effect: 'Read only',
        view: 'advanced',
        section: 'deposit-intake-title',
      },
    ],
  },
] as const;

export function ownerDashboardContentSecurityPolicy(
  runtime: Extract<OwnerControlRuntimeConfig, { enabled: true }>,
) {
  return [
    "default-src 'none'",
    "base-uri 'none'",
    `connect-src 'self' ${runtime.supabaseUrl}`,
    "form-action 'none'",
    "frame-ancestors 'none'",
    "img-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
  ].join('; ');
}

export function ownerDashboardHtml(runtime: Extract<OwnerControlRuntimeConfig, { enabled: true }>) {
  const deploymentLabel = 'Production';
  const deploymentLabelLower = deploymentLabel.toLowerCase();
  const lede = 'Review payments, manage Players, and keep FetanAgent running.';
  const footer =
    'Production control. Financial actions remain governed by explicit audited switches.';
  const controlDirectory = OWNER_CONTROL_GROUPS.map(
    (group) => `
          <div class="owner-control-group">
            <h3>${group.title}</h3>
            <div class="owner-control-grid">
              ${group.controls
                .map(
                  (control) => `<button class="owner-control-link" type="button"
                data-owner-control-view="${control.view}" data-owner-control-section="${control.section}"
                ${'focus' in control ? `data-owner-control-focus="${control.focus}"` : ''}>
                <span class="owner-control-label">${control.label}</span>
                <span class="owner-control-effect">${control.effect}</span>
                <span class="owner-control-description">${control.description}</span>
              </button>`,
                )
                .join('')}
            </div>
          </div>`,
  ).join('');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light" />
    <title>FetanAgent Owner</title>
    <link rel="stylesheet" href="/owner/styles.css" />
  </head>
  <body>
    <main class="shell">
      <header>
        <p class="eyebrow">Private ${deploymentLabelLower} control</p>
        <h1>FetanAgent Owner</h1>
        <p class="lede">${lede}</p>
      </header>

      <section class="panel" id="login-panel" aria-labelledby="login-title">
        <h2 id="login-title">Owner sign in</h2>
        <p class="receipt-label">
          Sign in to manage payments, Players, and system settings. This browser tab can keep
          you signed in until you have been inactive for twelve hours, with a seven-day sign-in limit.
        </p>
        <form id="login-form">
          <label for="email">Email</label>
          <input id="email" name="email" type="email" autocomplete="username" required />
          <label for="password">Password</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required />
          <button type="submit">Sign in</button>
        </form>
      </section>

      <section class="panel" id="owner-panel" aria-labelledby="owner-title" hidden>
        <div class="panel-heading owner-heading">
          <div>
            <p class="status-ok">${deploymentLabel} · Owner access</p>
            <h2 id="owner-title">Owner workspace</h2>
          </div>
          <button class="secondary" id="logout-button" type="button">Sign out</button>
        </div>
        <p class="request-meta" id="owner-session-status"></p>
        <div class="pilot-warning" id="owner-session-warning" role="alert" hidden>
          <span id="owner-session-warning-text"></span>
          <button id="owner-stay-signed-in" type="button">Stay signed in</button>
        </div>
        <div class="owner-workspace">
          <nav class="owner-navigation" aria-label="Owner workspace">
            <p class="owner-navigation-label">DAILY WORK</p>
            <button id="owner-nav-home" type="button" data-owner-view="home" aria-current="page">Home</button>
            <button id="owner-nav-users" type="button" data-owner-view="users">Users</button>
            <button id="owner-nav-referrals" type="button" data-owner-view="referrals">Referrals</button>
            <button id="owner-nav-submitted" type="button" data-owner-view="submitted">Submitted payments</button>
            <button id="owner-nav-sms" type="button" data-owner-view="sms">Received SMS</button>
            <button id="owner-nav-players" type="button" data-owner-view="players">Players</button>
            <p class="owner-navigation-label">SETTINGS &amp; RECOVERY</p>
            <button id="owner-nav-methods" type="button" data-owner-view="methods">Payment methods</button>
            <button id="owner-nav-system" type="button" data-owner-view="system">Settings</button>
            <button id="owner-nav-advanced" type="button" data-owner-view="advanced">Advanced tools</button>
            <button id="owner-nav-controls" type="button" data-owner-view="controls">All controls</button>
          </nav>
          <div class="owner-workspace-content">
            <div class="owner-view-intro">
              <p class="eyebrow" id="owner-view-eyebrow">HOME</p>
              <h3 id="owner-view-title" tabindex="-1">Overview</h3>
              <p id="owner-view-description">See what needs attention and choose the exact control you need.</p>
            </div>
        <section class="review-section owner-control-directory" id="owner-control-directory" aria-labelledby="owner-controls-title">
          <h2 id="owner-controls-title">All Owner controls</h2>
          <p class="receipt-label">Find a specific control. Opening it does not run an action.</p>
          ${controlDirectory}
        </section>
        <section class="review-section" aria-labelledby="business-metrics-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Business snapshot</p>
              <h2 id="business-metrics-title">FetanAgent activity</h2>
            </div>
            <button class="secondary" id="business-metrics-refresh" type="button">Refresh</button>
          </div>
          <p class="receipt-label">Registered bot users are unique Telegram IDs. Credits count confirmed automatic deposits only. Times follow Ethiopia.</p>
          <div class="business-periods" role="group" aria-label="Reporting period">
            <button class="secondary" type="button" data-business-period="today" aria-pressed="true">Today</button>
            <button class="secondary" type="button" data-business-period="week" aria-pressed="false">This week</button>
            <button class="secondary" type="button" data-business-period="month" aria-pressed="false">This month</button>
          </div>
          <dl class="overview-grid" id="business-metrics-facts"></dl>
          <p class="request-meta" id="business-metrics-manual"></p>
          <p class="request-meta" id="business-metrics-status" role="status" aria-live="polite">Sign in to load activity.</p>
        </section>
        <section class="review-section" aria-labelledby="system-overview-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Live snapshot</p>
              <h2 id="system-overview-title">System status</h2>
            </div>
            <button class="secondary" id="system-overview-refresh" type="button">Refresh</button>
          </div>
          <p class="receipt-label">Live work and settings are checked here. Device reports become unknown when they are stale.</p>
          <p class="owner-attention" id="system-overview-attention" role="status" aria-live="polite">Sign in to check work that needs attention.</p>
          <div class="owner-alert-list" id="system-overview-alerts"></div>
          <p class="request-meta" id="system-overview-pauses"></p>
          <dl class="overview-grid" id="system-overview-facts"></dl>
          <p class="request-meta">Automatic Companion check-in: <strong id="system-overview-companion">Sign in to check.</strong></p>
          <p class="request-meta">Companion KemerBet sign-in: <strong id="system-overview-kemerbet-session">Sign in to check.</strong></p>
          <p class="request-meta">TeleBirr SMS verifier: <strong id="system-overview-telebirr-phone">Sign in to check.</strong></p>
          <p class="request-meta">CBE Birr SMS verifier: <strong id="system-overview-cbe-phone">Sign in to check.</strong></p>
          <p class="request-meta">Queued payment SMS waiting to upload: <strong id="system-overview-queued-sms">Sign in to check.</strong></p>
          <p class="request-meta" id="system-overview-status" role="status" aria-live="polite">Sign in to load system status.</p>
          <button class="secondary" id="system-overview-open-system" type="button">Open processing policy</button>
        </section>
        <section class="review-section" aria-labelledby="owner-users-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Customer directory</p>
              <h2 id="owner-users-title">Bot users</h2>
            </div>
            <button class="secondary" id="owner-users-refresh" type="button">Refresh</button>
          </div>
          <p class="receipt-label">Search by exact Telegram ID. The saved Player ID and credits from this user's submitted payments are for Owner review only.</p>
          <form id="owner-users-search-form" class="owner-users-search">
            <label for="owner-users-search">Telegram ID</label>
            <input id="owner-users-search" type="text" inputmode="numeric" autocomplete="off" maxlength="20" placeholder="All users" />
            <button type="submit">Search</button>
            <button class="secondary" id="owner-users-clear" type="button">Clear</button>
          </form>
          <p class="request-meta" id="owner-users-status" role="status" aria-live="polite">Open Users to load the directory.</p>
          <div id="owner-users-list" class="owner-users-list"></div>
          <button class="secondary" id="owner-users-more" type="button" hidden>Load more</button>
        </section>
        <section class="review-section" aria-labelledby="owner-referrals-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Invite &amp; Earn</p>
              <h2 id="owner-referrals-title">Referrals</h2>
            </div>
            <button class="secondary" id="owner-referrals-refresh" type="button">Refresh</button>
          </div>
          <p class="receipt-label">A reward is earned only after the invited user's first confirmed deposit of at least 25 ETB. Reward credits are manual and separate from customer deposits.</p>
          <dl class="transaction-facts" id="owner-referrals-facts"></dl>
          <div class="owner-referral-actions">
            <button id="owner-referrals-toggle" type="button" disabled>Loading referral status…</button>
          </div>
          <p class="request-meta" id="owner-referrals-enabled-status" role="status" aria-live="polite">Turning referrals off stops new invites, new rewards, and new credit requests. Earned balances and pending requests remain available for review.</p>
          <form id="owner-referrals-setting-form" class="owner-users-search">
            <label for="owner-referrals-reward">Reward per future qualified invite (ETB)</label>
            <input id="owner-referrals-reward" type="text" inputmode="decimal" autocomplete="off" required />
            <button id="owner-referrals-save" type="submit">Save reward</button>
          </form>
          <h3>Credit requests</h3>
          <label for="owner-referrals-filter">Show requests</label>
          <select id="owner-referrals-filter">
            <option value="pending">Pending</option>
            <option value="paid">Credited</option>
            <option value="rejected">Declined</option>
          </select>
          <p class="request-meta" id="owner-referrals-status" role="status" aria-live="polite">Open Referrals to load requests.</p>
          <div class="request-list" id="owner-referrals-list"></div>
          <button class="secondary transactions-more" id="owner-referrals-more" type="button" hidden>Show older requests</button>
        </section>
        <section class="review-section" aria-labelledby="receiver-sms-old-title">
          <div class="panel-heading">
            <h2 id="receiver-sms-old-title">Submitted payments <span class="waiting-badge" id="receiver-sms-old-badge" hidden></span></h2>
            <button class="secondary" id="receiver-sms-old-refresh" type="button">Refresh</button>
          </div>
          <p class="receipt-label">TeleBirr, CBE Birr, and CBE Bank payments appear together, newest submission first. Pending payments may still be processing; check each payment before a manual decision.</p>
          <label for="manual-payment-status-filter">Show payments</label>
          <select id="manual-payment-status-filter">
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>
          <p class="request-meta" id="receiver-sms-old-status" role="status" aria-live="polite">Sign in to load submitted payments.</p>
          <div class="request-list" id="receiver-sms-old-list"></div>
          <button class="secondary transactions-more" id="manual-payment-more" type="button" hidden>Show older payments</button>
        </section>
        <section class="review-section" id="onewin-payment-reviews" aria-labelledby="onewin-payment-reviews-title" hidden>
          <div class="panel-heading">
            <h2 id="onewin-payment-reviews-title">1win payment reviews</h2>
            <button class="secondary" id="onewin-payment-reviews-refresh" type="button">Refresh</button>
          </div>
          <p class="receipt-label">These cases are separate from KemerBet payments. Check the verified payment, 1win User ID, and credit attempt before making any decision.</p>
          <p class="request-meta" id="onewin-payment-reviews-status" role="status" aria-live="polite"></p>
          <div class="request-list" id="onewin-payment-reviews-list"></div>
          <button class="secondary transactions-more" id="onewin-payment-reviews-more" type="button" hidden>Show older 1win reviews</button>
        </section>
        <section class="review-section" aria-labelledby="cbe-bank-manual-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Outside credit record</p>
              <h2 id="cbe-bank-manual-title">CBE Bank · Manually credited</h2>
            </div>
          </div>
          <p class="receipt-label">Enter only the FT after you have already completed the outside credit. The FT must never have been submitted to the bot. Recording it permanently blocks automatic reuse; no customer message is sent.</p>
          <form id="cbe-bank-manual-form" autocomplete="off">
            <label for="cbe-bank-manual-reference">CBE Bank transaction ID</label>
            <input id="cbe-bank-manual-reference" name="reference" type="text"
              pattern="[Ff][Tt][A-Za-z0-9]{10}" minlength="12" maxlength="12"
              placeholder="FT…" autocomplete="off" required />
            <button id="cbe-bank-manual-submit" type="submit">Mark manually credited</button>
          </form>
          <button class="secondary cbe-bank-manual-history-toggle" id="cbe-bank-manual-history-toggle" type="button"
            aria-expanded="false" aria-controls="cbe-bank-manual-history">See manually credited CBE Bank payments</button>
          <div id="cbe-bank-manual-history" hidden>
            <div class="panel-heading">
              <p class="request-meta" id="cbe-bank-manual-status" role="status" aria-live="polite">Open to load manual CBE Bank credits.</p>
              <button class="secondary" id="cbe-bank-manual-refresh" type="button">Refresh</button>
            </div>
            <div class="request-list" id="cbe-bank-manual-list"></div>
          </div>
        </section>
        <section class="review-section" aria-labelledby="receiver-sms-inbox-title">
          <div class="panel-heading">
            <h2 id="receiver-sms-inbox-title">Received payment SMS</h2>
            <button class="secondary" id="receiver-sms-inbox-refresh" type="button">Refresh</button>
          </div>
          <p class="receipt-label">The latest 50 TeleBirr and CBE Birr payment SMS appear here automatically, newest first. Mark manually credited only after resolving a payment outside FetanAgent.</p>
          <form id="receiver-sms-inbox-filters" class="sms-inbox-filters" autocomplete="off">
            <div>
              <label for="receiver-sms-inbox-provider-filter">Provider</label>
              <select id="receiver-sms-inbox-provider-filter">
                <option value="all">Both providers</option>
                <option value="telebirr">TeleBirr</option>
                <option value="cbe_birr">CBE Birr</option>
              </select>
            </div>
            <div>
              <label for="receiver-sms-inbox-status-filter">Show</label>
              <select id="receiver-sms-inbox-status-filter">
                <option value="all">All statuses</option>
                <optgroup label="Needs attention">
                  <option value="unmatched">No customer submission</option>
                  <option value="submission_waiting">Waiting for payment match</option>
                  <option value="pending_review">Pending review</option>
                  <option value="awaiting_manual_credit">Awaiting manual credit</option>
                  <option value="auto_not_credited">Automatic credit stopped</option>
                </optgroup>
                <optgroup label="Processing or finished">
                  <option value="auto_processing">Automatic credit processing</option>
                  <option value="auto_credited">Automatically credited</option>
                  <option value="manually_credited">Manually credited</option>
                  <option value="auto_used">Reference already used</option>
                  <option value="rejected">Rejected</option>
                </optgroup>
              </select>
            </div>
            <button class="secondary" id="receiver-sms-inbox-clear" type="button">Clear filters</button>
          </form>
          <p class="request-meta" id="receiver-sms-inbox-status" role="status" aria-live="polite">Sign in to load received payments.</p>
          <div class="request-list" id="receiver-sms-inbox-list"></div>
          <button class="secondary transactions-more" id="receiver-sms-inbox-more" type="button" hidden>Show older SMS</button>
        </section>
        <section class="review-section" aria-labelledby="telebirr-fast-alert-title">
          <h2 id="telebirr-fast-alert-title">TeleBirr payment reviews</h2>
          <p class="request-meta" id="telebirr-fast-alert-status" role="status">
            Loading payment review alerts…
          </p>
        </section>
        <section class="review-section" aria-labelledby="support-contact-title">
          <div class="panel-heading">
            <h2 id="support-contact-title">Customer support</h2>
            <button class="secondary" id="support-contact-refresh" type="button">Refresh saved contact</button>
          </div>
          <p class="receipt-label">
            Choose the Telegram username customers can contact for help. Only this username is
            published; this setting does not change any payment or account permissions.
          </p>
          <p class="request-meta" id="support-contact-saved">Sign in to load the saved contact.</p>
          <form id="support-contact-form" autocomplete="off" novalidate>
            <label for="support-contact-username">Public Telegram username (optional @)</label>
            <input id="support-contact-username" name="telegramUsername" type="text"
              maxlength="33" autocomplete="off" spellcheck="false" autocapitalize="none"
              aria-describedby="support-contact-help support-contact-preview" />
            <p class="receipt-label" id="support-contact-help">
              Use 5–32 letters, digits, or underscores. Leave blank to disable the public contact.
              Check the preview yourself before approving it; FetanAgent does not verify who owns it.
            </p>
            <p class="request-meta" id="support-contact-preview">No public contact will be published.</p>
            <a id="support-contact-link" target="_blank" rel="noopener noreferrer" hidden>Check Telegram preview</a>
            <label class="confirmation-row" for="support-contact-confirmation">
              <input id="support-contact-confirmation" name="confirmation" type="checkbox" />
              I checked the preview, control this username, and approve making it public; if blank,
              I approve disabling the public contact.
            </label>
            <div class="actions">
              <button id="support-contact-save" type="submit" disabled>Save support contact</button>
              <button class="secondary" id="support-contact-clear" type="button">Clear draft / disable contact</button>
            </div>
          </form>
          <p class="request-meta" id="support-contact-feedback" role="status" aria-live="polite" aria-atomic="true" hidden></p>
        </section>
        <section class="review-section" aria-labelledby="kemerbet-signin-title">
          <h2 id="kemerbet-signin-title">KemerBet automatic sign-in</h2>
          <p class="receipt-label">Set the agent username and password the paired Companion uses when KemerBet asks it to sign in.</p>
          <p class="request-meta" id="kemerbet-signin-status" role="status">Open System to load sign-in settings.</p>
          <form id="kemerbet-signin-form" autocomplete="off" novalidate>
            <label for="kemerbet-signin-username">Username</label>
            <input id="kemerbet-signin-username" type="text" maxlength="128" autocomplete="off" autocapitalize="none" spellcheck="false" />
            <label for="kemerbet-signin-password">Password</label>
            <input id="kemerbet-signin-password" type="password" maxlength="256" autocomplete="new-password" />
            <p class="receipt-label">The saved password is never shown here. Enter it again when changing these settings.</p>
            <button id="kemerbet-signin-save" type="submit">Save sign-in</button>
          </form>
        </section>
        <section class="review-section" aria-labelledby="withdrawal-contact-title">
          <div class="panel-heading">
            <h2 id="withdrawal-contact-title">Manual withdrawal contact</h2>
            <button class="secondary" id="withdrawal-contact-refresh" type="button">Refresh saved contact</button>
          </div>
          <p class="receipt-label">
            Customers with a saved Player ID can tap Withdraw in the Telegram bot to open this
            person's chat. This only connects them to a person; no withdrawal is submitted or paid.
          </p>
          <p class="request-meta" id="withdrawal-contact-saved">Sign in to load the saved contact.</p>
          <form id="withdrawal-contact-form" autocomplete="off" novalidate>
            <label for="withdrawal-contact-username">Withdrawal handler's Telegram username (optional @)</label>
            <input id="withdrawal-contact-username" name="telegramUsername" type="text"
              maxlength="33" autocomplete="off" spellcheck="false" autocapitalize="none"
              aria-describedby="withdrawal-contact-help withdrawal-contact-preview" />
            <p class="receipt-label" id="withdrawal-contact-help">
              Use 5–32 letters, digits, or underscores. Leave blank to disable the link.
              Check the preview yourself before approving it; FetanAgent does not verify who owns it.
            </p>
            <p class="request-meta" id="withdrawal-contact-preview">No withdrawal contact will be published.</p>
            <a id="withdrawal-contact-link" target="_blank" rel="noopener noreferrer" hidden>Check Telegram preview</a>
            <label class="confirmation-row" for="withdrawal-contact-confirmation">
              <input id="withdrawal-contact-confirmation" name="confirmation" type="checkbox" />
              I checked the preview, control this username, and approve making it the withdrawal
              contact; if blank, I approve disabling the link.
            </label>
            <div class="actions">
              <button id="withdrawal-contact-save" type="submit" disabled>Save withdrawal contact</button>
              <button class="secondary" id="withdrawal-contact-clear" type="button">Clear draft / disable link</button>
            </div>
          </form>
          <p class="request-meta" id="withdrawal-contact-feedback" role="status" aria-live="polite" aria-atomic="true" hidden></p>
        </section>
        <section class="review-section" aria-labelledby="platform-play-title">
          <div class="panel-heading">
            <h2 id="platform-play-title">Play destination</h2>
            <button class="secondary" id="platform-play-refresh" type="button">Refresh saved link</button>
          </div>
          <p class="receipt-label">Eligible customers see the selected platform's Play website. New buttons use the current link; buttons already sent keep their previous website. The link does not transfer money.</p>
          <p class="request-meta" id="platform-play-saved">Sign in to load the saved link.</p>
          <form id="platform-play-form" autocomplete="off" novalidate>
            <label for="platform-play-platform">Platform</label>
            <select id="platform-play-platform" name="platformCode">
              <option value="kemerbet">KemerBet</option>
            </select>
            <label for="platform-play-url">Play website for the selected platform (full HTTPS URL)</label>
            <input id="platform-play-url" name="destinationUrl" type="url" maxlength="2048"
              autocomplete="off" spellcheck="false" autocapitalize="none" />
            <p class="receipt-label">Leave blank to disable Play. Check the destination carefully before saving.</p>
            <p class="request-meta" id="platform-play-preview">No Play destination will be published.</p>
            <a id="platform-play-link" target="_blank" rel="noopener noreferrer" hidden>Check website preview</a>
            <label class="confirmation-row" for="platform-play-confirmation">
              <input id="platform-play-confirmation" name="confirmation" type="checkbox" />
              I checked this destination and approve opening it for users of the selected platform; if blank, I approve disabling Play.
            </label>
            <div class="actions">
              <button id="platform-play-save" type="submit" disabled>Save Play destination</button>
              <button class="secondary" id="platform-play-clear" type="button">Clear draft / disable Play</button>
            </div>
          </form>
          <p class="request-meta" id="platform-play-feedback" role="status" aria-live="polite" aria-atomic="true" hidden></p>
        </section>

        <section class="review-section" aria-labelledby="player-review-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Non-claiming review</p>
              <h2 id="player-review-title">KemerBet Player ID requests</h2>
            </div>
            <button class="secondary" id="refresh-requests-button" type="button">Refresh</button>
          </div>
          <p class="receipt-label">
            Record only whether the submitted ID was found. This does not prove ownership and
            never enables deposits. Use found or not-found only after an independent manual
            KemerBet lookup.
          </p>
          <div class="request-list" id="player-request-list"></div>
        </section>

        <section class="review-section" aria-labelledby="player-association-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Explicit ownership confirmation</p>
              <h2 id="player-association-title">Player ID ownership associations</h2>
            </div>
          </div>
          <p class="receipt-label">
            Confirm only after independently verifying that this Telegram customer controls the
            KemerBet account. This records the ownership association only. Deposit eligibility is
            a separate financial decision below.
          </p>
          <div class="request-list" id="player-association-list"></div>
        </section>

        <section class="review-section" aria-labelledby="player-eligibility-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Audited financial gate</p>
              <h2 id="player-eligibility-title">Deposit eligibility decisions</h2>
            </div>
          </div>
          <p class="receipt-label">
            Approve only an active, validated, Owner-associated Player ID after financial review.
            Revocation blocks future deposit requests. This decision does not open a deposit,
            verify a payment, credit KemerBet, or move money.
          </p>
          <div class="request-list" id="player-eligibility-list"></div>
          <details class="owner-eligible-players" id="player-eligibility-current" hidden>
            <summary id="player-eligibility-current-summary">Already eligible</summary>
            <div class="request-list" id="player-eligibility-current-list"></div>
          </details>
        </section>

        <section class="review-section" aria-labelledby="kemerbet-readiness-cohort-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">One-use no-transfer bridge</p>
              <h2 id="kemerbet-readiness-cohort-title">KemerBet readiness cohort</h2>
            </div>
          </div>
          <p class="receipt-label">
            Prepare the server-only one-use input for exactly five active, valid, currently
            eligible KemerBet Players. The browser sends no Player identifiers, amount, or digest;
            the server re-checks the current Owner eligibility records before preparing it.
          </p>
          <p class="pilot-warning">
            This does not click Transfer, enable the executor, credit KemerBet, or move money.
            A different cohort cannot replace an already prepared one-use input.
          </p>
          <p class="request-meta" id="kemerbet-readiness-cohort-status">
            Sign in to load the current eligible Player count.
          </p>
          <form id="kemerbet-readiness-cohort-form">
            <label class="confirmation-row" for="kemerbet-readiness-cohort-confirmation">
              <input id="kemerbet-readiness-cohort-confirmation" type="checkbox" />
              I approve preparing the current exact five-Player readiness cohort. Transfer remains
              disabled and no money will move.
            </label>
            <button id="kemerbet-readiness-cohort-button" type="submit" disabled>
              Prepare one-use readiness cohort
            </button>
          </form>
        </section>

        <section class="review-section" aria-labelledby="platform-controls-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Your platforms</p>
              <h2 id="platform-controls-title">Platforms</h2>
            </div>
          </div>
          <p class="receipt-label">Turn a platform Off to hide its customer actions and pause new deposits. Existing paid cases, Owner reviews, and credit reconciliation remain available. Payment methods have separate switches below.</p>
          <div class="request-card payment-method-card" id="kemerbet-route-card" hidden>
            <h3>KemerBet</h3>
            <p id="kemerbet-route-status" role="status" aria-live="polite"></p>
            <div class="request-actions">
              <button id="kemerbet-route-toggle" type="button" disabled>Checking…</button>
              <button class="secondary" id="kemerbet-route-refresh" type="button">Refresh KemerBet</button>
            </div>
          </div>
          <div class="request-card payment-method-card" id="onewin-route-card" hidden>
            <h3>1win</h3>
            <p id="onewin-route-status" role="status" aria-live="polite"></p>
            <div class="request-actions">
              <button id="onewin-route-toggle" type="button" disabled>Checking…</button>
              <button class="secondary" id="onewin-route-refresh" type="button">Refresh 1win</button>
            </div>
          </div>
        </section>
        <section class="review-section" aria-labelledby="payment-methods-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Your payment methods</p>
              <h2 id="payment-methods-title">Payment methods</h2>
            </div>
            <button class="secondary" id="payment-methods-refresh" type="button">Refresh</button>
          </div>
          <p class="receipt-label">Pause new deposits here. Unfinished payments are held for Owner review. TeleBirr and CBE Birr can resume together when ready; CBE Bank has its own method control below.</p>
          <div class="request-card" id="deposit-availability-card">
            <h3>Accept deposits</h3>
            <p id="deposit-availability-status" role="status" aria-live="polite">Sign in to check.</p>
            <button id="deposit-availability-toggle" type="button" disabled>Checking…</button>
          </div>
          <div class="request-list" id="payment-methods-list"></div>
          <p class="request-meta" id="payment-methods-feedback" role="status" aria-live="polite">Sign in to load payment methods.</p>
        </section>
        <section class="review-section" aria-labelledby="receiver-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Receiving details</p>
              <h2 id="receiver-title">Change a receiver</h2>
            </div>
            <button class="secondary" id="receiver-refresh-button" type="button">Refresh</button>
          </div>
          <p class="receipt-label">Choose a method, enter its official receiving name and number, then save. Previous payment records stay intact. The full number is visible to the signed-in Owner.</p>
          <p class="receipt-label">
            A saved receiver appears on the next bot deposit request. TeleBirr and CBE Birr submissions
            are held for Owner review until a signed payment SMS verifies the new receiver.
            Resolve any in-progress credit before changing an account.
          </p>
          <form id="receiver-form" autocomplete="off">
            <label for="receiver-provider">Provider</label>
            <select id="receiver-provider" name="providerCode" required>
              <option value="telebirr">TeleBirr</option>
              <option value="cbe_birr">CBE Birr</option>
              <option value="cbe_bank">CBE Bank</option>
            </select>
            <label for="receiver-holder-name">Official receiver full name</label>
            <input id="receiver-holder-name" name="accountHolderName" type="text"
              minlength="2" maxlength="160" autocomplete="off" required />
            <label id="receiver-account-reference-label" for="receiver-account-reference">TeleBirr receiving number (digits only)</label>
            <input id="receiver-account-reference" name="accountReference" type="text"
              inputmode="numeric" pattern="[0-9]{9,24}" minlength="9" maxlength="24"
              autocomplete="off" required />
            <label class="sr-only" for="receiver-rotation-reason">Reason</label>
            <select id="receiver-rotation-reason" name="rotationReason" required hidden>
              <option value="initial_configuration">Initial configuration</option>
              <option value="account_rotation">Account rotation</option>
              <option value="provider_incident_recovery">Provider incident recovery</option>
              <option value="owner_correction">Owner correction</option>
            </select>
            <label class="confirmation-row" for="receiver-confirmation">
              <input id="receiver-confirmation" name="confirmation" type="checkbox" required />
              <span id="receiver-confirmation-text">I checked the official receiver name and complete number. The paired phone is configured for the new receiver; submissions will be held for Owner review until its signed SMS check passes.</span>
            </label>
            <button id="receiver-submit-button" type="submit">Save receiving details</button>
          </form>
          <form id="receiver-display-name-form" autocomplete="off">
            <h3>Name shown to customers</h3>
            <p class="receipt-label">Edit the name on new bot deposit instructions. The official name used to verify bank receipts stays unchanged.</p>
            <p class="receipt-label" id="receiver-display-name-status" role="status" aria-live="polite">Loading receiving details…</p>
            <label for="receiver-customer-name">Bot receiving name</label>
            <input id="receiver-customer-name" name="customerDisplayName" type="text"
              minlength="2" maxlength="160" autocomplete="off" required disabled />
            <button id="receiver-display-name-submit" type="submit" disabled>Save bot name</button>
          </form>
          <details>
            <summary>View receiving-account history</summary>
            <div class="request-list" id="receiver-list"></div>
          </details>
          ${
            runtime.cbeBirrReceiverV2RotationEnabled
              ? `
          <form id="cbe-upgrade-form" autocomplete="off" hidden>
            <h3>Protect the current CBE Birr receiver for receipt lookup</h3>
            <p class="receipt-label" id="cbe-upgrade-status" role="status" aria-live="polite">
              Refresh receiving-account history before preparing this upgrade.
            </p>
            <label for="cbe-upgrade-phone">Same full CBE Birr receiving phone (251 + nine digits)</label>
            <input id="cbe-upgrade-phone" name="accountReference" type="password"
              inputmode="numeric" pattern="251[0-9]{9}" minlength="12" maxlength="12"
              autocomplete="new-password" required />
            <label class="confirmation-row" for="cbe-upgrade-confirmation">
              <input id="cbe-upgrade-confirmation" name="confirmation" type="checkbox" required />
              I checked the same active CBE Birr receiver and approve a new protected revision.
              This does not enable CBE Birr deposits.
            </label>
            <button id="cbe-upgrade-submit" type="submit" disabled>Upgrade CBE Birr protection</button>
          </form>`
              : ''
          }
          <p class="request-meta" id="receiver-feedback" role="status" aria-live="polite" aria-atomic="true" hidden></p>
        </section>

        <section class="review-section" aria-labelledby="kemerbet-companion-title">
          <div class="kemerbet-session" id="kemerbet-lookup-profile-setup"
            role="region" aria-labelledby="kemerbet-agent-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Required no-money lookup setup</p>
              <h2 id="kemerbet-agent-title">KemerBet lookup profile</h2>
            </div>
            <button class="secondary" id="kemerbet-agent-refresh-button" type="button" disabled>Refresh</button>
          </div>
          <p class="receipt-label">
            Prepare the opaque database profile required before FetanAgent can issue a signed
            exact-five lookup to the local Windows companion. This is not the companion's local
            Chrome profile. FetanAgent never asks for or stores a KemerBet password, OTP, cookie,
            session export, agent ID, or username here. Rotation retires the previous revision.
          </p>
          <p class="pilot-warning">
            This setup does not sign in, run a lookup, click Transfer, enable the executor, or move
            money. It is accepted only while every financial/provider/pilot switch is disabled.
          </p>
          <p class="request-meta" id="kemerbet-agent-profile-status" role="status"
            aria-live="polite" aria-atomic="true">
            Sign in to check whether profile setup is required.
          </p>
          <div class="request-list" id="kemerbet-agent-profile-list"></div>
          <form id="kemerbet-agent-profile-form" autocomplete="off">
            <label for="kemerbet-agent-profile-reason">Reason</label>
            <select id="kemerbet-agent-profile-reason" name="configurationReason" required>
              <option value="initial_configuration">Initial configuration</option>
              <option value="agent_rotation">Agent profile rotation</option>
              <option value="security_recovery">Security recovery</option>
              <option value="owner_correction">Owner correction</option>
            </select>
            <label class="confirmation-row" for="kemerbet-agent-profile-confirmation">
              <input id="kemerbet-agent-profile-confirmation" name="confirmation" type="checkbox" required />
              I approve creating a new opaque KemerBet lookup-profile revision and retiring any
              current revision. This does not sign in or move money.
            </label>
            <button id="kemerbet-agent-profile-submit" type="submit">
              Prepare no-money KemerBet profile
            </button>
          </form>
          </div>
          <div class="kemerbet-session" aria-labelledby="kemerbet-companion-title">
            <p class="status-ok">Local identity validation</p>
            <h2 id="kemerbet-companion-title">KemerBet no-money Companion setup</h2>
            <p class="receipt-label">
              Use a separate Chrome window on this computer for KemerBet sign-in. This
              moves sign-in off the datacenter and remote preview. Complete any CAPTCHA normally
              in Chrome. The dedicated profile stays on your computer, and the companion keeps
              the guarded window open for up to twelve hours after the exact locally bound agent
              header is verified.
              KemerBet can end its own session earlier. Credentials,
              CAPTCHA values, cookies, and browser storage never pass through this Owner page.
            </p>
            <p class="pilot-warning">
              This companion release verifies the exact agent-header identity locally and stores
              only a Windows-protected fingerprint. It has no payment execution capability.
              Provider financial requests are blocked even if KemerBet shows a Transfer button.
              The pairing package below grants public-key enrollment only. A separate signed
              command can authorize exactly five find-only Player-ID lookups.
            </p>
            <div class="device-pairing" aria-labelledby="companion-connection-title">
              <h3 id="companion-connection-title">Read-only lookup Companion connection</h3>
              <p>This older lookup-channel check is separate from the automatic Companion check-in on Home.</p>
              <p id="companion-connection-status" role="status" aria-live="polite">Sign in to check the companion connection.</p>
              <p id="companion-connection-detail"></p>
              <p id="companion-connection-guidance"></p>
              <p>Connected means an authenticated companion check-in within the last minute.
                It does not confirm the current KemerBet sign-in or payment readiness.
                This check does not send commands or move money. Refreshes every 20 seconds while this page is visible.</p>
              <button id="companion-connection-refresh" type="button" disabled>Refresh connection</button>
            </div>
            <div class="actions companion-actions">
              <a href="https://github.com/payrelayy/payrelayy/releases/latest/download/FetanAgent-Windows-Companion.zip"
                target="_blank" rel="noopener noreferrer"
                aria-describedby="companion-download-help">Download Windows companion ZIP (new tab)</a>
              <a class="secondary-link"
                href="https://github.com/payrelayy/payrelayy/releases/latest/download/FetanAgent-Windows-Companion.zip.sha256"
                target="_blank" rel="noopener noreferrer"
                aria-describedby="companion-download-help">Download SHA-256 checksum (new tab)</a>
            </div>
            <div id="companion-download-help" class="receipt-label">
              <p>If the companion is already connected, no download or re-pairing is needed.
                Keep the installed companion and its separate Chrome window open.</p>
              <p>Download links open a new tab so this Owner page stays open. If a download says
                &ldquo;Not Found&rdquo; or is blocked, check the assets on the
                <a href="https://github.com/payrelayy/payrelayy/releases"
                  target="_blank" rel="noopener noreferrer">official FetanAgent GitHub releases page (new tab)</a>
                for the companion ZIP and its matching SHA-256 checksum.</p>
              <p>If the file is still unavailable, report the exact error text without passwords,
                pairing packages, or signed download URLs. Do not turn off browser or antivirus
                protection to force a download. A download error does not require a new pairing.</p>
            </div>
            <ol class="companion-steps">
              <li>Extract the ZIP once.</li>
              <li>Double-click <strong>Start FetanAgent Companion.vbs</strong>.</li>
              <li>On first use, enter the exact visible KemerBet agent-header identity locally.</li>
              <li>Sign in only in the separate Chrome window and leave it open.</li>
            </ol>
            <div class="device-pairing" aria-labelledby="companion-device-pairing-title">
              <p class="status-ok">Public-key enrollment only</p>
              <h3 id="companion-device-pairing-title">Pair this Windows companion</h3>
              <p class="receipt-label">
                Create one twelve-hour package after the exact local KemerBet identity is verified.
                The companion generates its private P-256 key on this computer and protects it with
                Windows DPAPI. Only the public key is enrolled. Lookup, Amount, Notes, Transfer,
                settlement, and money movement are not granted by the pairing package.
              </p>
              <p class="request-meta" id="companion-device-pairing-status">
                Sign in to check pairing readiness.
              </p>
              <form id="companion-device-pairing-form">
                <label class="confirmation-row" for="companion-device-pairing-confirmation">
                  <input id="companion-device-pairing-confirmation" type="checkbox" />
                  I approve one public-key pairing package for this Windows companion. It grants
                  no lookup or financial authority.
                </label>
                <button id="companion-device-pairing-button" type="submit" disabled>
                  Create one-use Windows pairing package
                </button>
              </form>
              <div class="pairing-receipt" id="companion-device-pairing-receipt" hidden>
                <p class="receipt-label">Paste this only into the local FetanAgent companion launcher.</p>
                <output class="pairing-package" id="companion-device-pairing-package"></output>
                <div class="actions">
                  <button id="companion-device-pairing-copy-button" type="button">Copy package</button>
                  <button class="secondary" id="companion-device-pairing-clear-button" type="button">
                    Clear from page
                  </button>
                </div>
              </div>
            </div>
            <div class="device-pairing" aria-labelledby="companion-lookup-title">
              <p class="status-ok">Signed read-only readiness check</p>
              <h3 id="companion-lookup-title">Run exact-five KemerBet lookup</h3>
              <p class="receipt-label">
                This sends the current five eligible Player IDs only to the paired local companion.
                It performs five sequential Find actions and returns only redacted counts. Amount,
                Notes, Transfer, settlement, execution, and money movement remain disabled.
              </p>
              <p class="request-meta" id="companion-lookup-status" role="status"
                aria-live="polite" aria-atomic="true">
                Sign in to check lookup readiness.
              </p>
              <form id="companion-lookup-form">
                <label class="confirmation-row" for="companion-lookup-confirmation">
                  <input id="companion-lookup-confirmation" type="checkbox" />
                  I approve one expiring, signed command for exactly five find-only lookups. No
                  amount or final action is authorized.
                </label>
                <button id="companion-lookup-button" type="submit" disabled>
                  Run five read-only lookups
                </button>
              </form>
              <dl class="status-grid" id="companion-lookup-result" hidden></dl>
            </div>
          </div>
          <div class="kemerbet-session" aria-labelledby="kemerbet-session-title" hidden inert>
            <h3 id="kemerbet-session-title">Private KemerBet sign-in</h3>
            <p class="receipt-label">
              Open a ten-minute isolated sign-in window, then click the preview and type directly
              into KemerBet. After successful sign-in, the locked authenticated browser is retained
              for up to twelve hours, including across Owner-page re-authentication. Passwords and
              OTPs are never sent to chat, Git, Supabase, or FetanAgent logs. Transfer is blocked,
              and all input locks as soon as sign-in is detected.
            </p>
            <p class="request-meta" id="kemerbet-session-status" role="status"
              aria-live="polite" aria-atomic="true">
              Load an active KemerBet profile to check sign-in readiness.
            </p>
            <label class="confirmation-row" for="kemerbet-session-confirmation">
              <input id="kemerbet-session-confirmation" type="checkbox" />
              I approve opening a ten-minute private KemerBet sign-in browser. I will enter
              credentials only inside the preview. Transfer remains blocked.
            </label>
            <div class="review-actions">
              <button id="kemerbet-session-start-button" type="button" disabled>
                Start private sign-in
              </button>
              <button class="danger" id="kemerbet-session-stop-button" type="button" disabled>
                Stop private sign-in
              </button>
            </div>
            <canvas id="kemerbet-session-canvas" width="1280" height="720" tabindex="0"
              aria-label="Private KemerBet sign-in browser" hidden></canvas>
          </div>
        </section>

        <section class="review-section" aria-labelledby="execution-readiness-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Read-only diagnosis</p>
              <h2 id="execution-readiness-title">Private pilot execution readiness</h2>
            </div>
            <button class="secondary" id="execution-readiness-refresh" type="button">
              Refresh status
            </button>
          </div>
          <p class="receipt-label">
            This status preview cannot activate the companion or move money. After separate
            live activation, use the one-deposit approval control below.
          </p>
          <p class="request-meta" id="execution-readiness-status" role="status">
            Sign in to check execution readiness.
          </p>
          <dl id="execution-readiness-facts"></dl>
        </section>

        <section class="review-section" aria-labelledby="routine-processing-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Persistent business policy</p>
              <h2 id="routine-processing-title">Routine TeleBirr processing</h2>
            </div>
            <button class="secondary" id="routine-processing-refresh" type="button">Refresh policy</button>
          </div>
          <p class="receipt-label">
            25–25,000 ETB per automatic deposit, any active deposit-eligible Player, no daily or deposit-count
            quota. Process one at a time; uncertain results pause the queue. This policy has no
            expiry. Saving it does not turn payment switches live, but reauthorizing a paused policy
            can resume processing if those switches are already live.
          </p>
          <p class="request-meta" id="routine-processing-status" role="status">Sign in to load the saved policy.</p>
          <div class="review-actions">
            <button id="routine-processing-save" type="button" disabled>Save persistent routine policy</button>
            <button class="danger" id="routine-processing-stop" type="button" disabled>Stop routine policy</button>
          </div>
          <details class="device-pairing" aria-labelledby="routine-phone-pairing-title">
            <summary id="routine-phone-pairing-title">Phone setup and recovery</summary>
            <p class="receipt-label">Create one 12-character code and enter it in the FetanAgent SMS Verifier app.
              The phone starts reading SMS after pairing. The code has no time limit, works once,
              and is replaced if you create another. A paired phone needs no scheduled renewal.
              You can revoke a phone below if it is lost or replaced.</p>
            <button id="receiver-sms-code-button" type="button" disabled>Create pairing code</button>
            <p class="request-meta" id="receiver-sms-code-status" role="status"></p>
            <div class="pairing-receipt" id="receiver-sms-code-wrap" hidden>
              <output class="pairing-package" id="receiver-sms-code-value"></output>
              <button id="receiver-sms-code-copy" type="button">Copy code</button>
            </div>
            <div hidden>
            <p class="receipt-label">This is separate from the five-Player pilot. Create a twelve-hour
              challenge, paste it directly into the dedicated Android app, then paste its signed
              proof back to this same Owner tab promptly. Sign in before creating the challenge;
              its twelve-hour timer starts only when you create it. Enrollment only records phone key possession; it cannot poll
              assignments, verify payments, execute deposits, or move money. A live receiver SMS phone
              can renew its expired enrollment while the Owner has paused new deposits and no
              execution work is open.</p>
            <p class="pilot-warning">Do not send the challenge or proof through Telegram, email,
              chat, screenshots, or issue comments. Keep the phone clock set automatically.
              If a submission is uncertain, retry the exact same proof before expiry.</p>
            <p class="request-meta" id="routine-phone-pairing-status" role="status">Sign in to prepare routine pairing.</p>
            <form id="routine-phone-challenge-form">
              <label class="confirmation-row" for="routine-phone-challenge-confirmation">
                <input id="routine-phone-challenge-confirmation" type="checkbox" />
                I approve a routine-only phone challenge while new deposits are paused or all
                financial switches are off.
              </label>
              <button id="routine-phone-challenge-button" type="submit" disabled>Create routine challenge</button>
            </form>
            <div class="pairing-receipt" id="routine-phone-challenge-receipt" hidden>
              <p class="receipt-label">One-use challenge package (twelve hours)</p>
              <output class="pairing-package" id="routine-phone-challenge-package"></output>
              <button id="routine-phone-challenge-copy" type="button">Copy challenge to phone</button>
            </div>
            <form id="routine-phone-proof-form">
              <label for="routine-phone-proof-input">Signed proof from the phone</label>
              <input id="routine-phone-proof-input" type="password" autocomplete="off"
                spellcheck="false" maxlength="4096" disabled />
              <label class="confirmation-row" for="routine-phone-proof-confirmation">
                <input id="routine-phone-proof-confirmation" type="checkbox" />
                I confirm this proof came directly from my dedicated phone. Enrollment is no-money only.
              </label>
              <button id="routine-phone-proof-button" type="submit" disabled>Verify and enroll phone</button>
            </form>
            <p class="request-meta" id="routine-phone-enrollment-status" role="status"></p>
            </div>
            <div class="pairing-receipt" aria-labelledby="routine-receipt-title">
              <h4 id="routine-receipt-title">Paired phones</h4>
              <div hidden>
              <p class="receipt-label">Load active phones and select the exact enrollment for this receipt. This does not
                create a challenge, pair another phone, poll TeleBirr, or enable deposits.
                The receipt is available only after a separate signer is provisioned.</p>
              <label class="confirmation-row" for="routine-receipt-confirmation">
                <input id="routine-receipt-confirmation" type="checkbox" />
                I want the signed receipt for my existing no-money phone enrollment.
              </label>
              <button id="routine-receipt-button" type="button" disabled>Retrieve signed receipt</button>
              <p class="request-meta" id="routine-receipt-status" role="status"></p>
              <div id="routine-receipt-package-wrap" hidden>
                <output class="pairing-package" id="routine-receipt-package"></output>
                <button id="routine-receipt-copy" type="button">Copy receipt to phone</button>
              </div>
              </div>
              <p class="receipt-label">Load your paired phones and select the exact one if you need to revoke it.</p>
              <button id="routine-phones-load" type="button" disabled>Load paired phones</button>
              <p class="request-meta" id="routine-phones-status" role="status"></p>
              <label for="routine-phones-select" id="routine-phones-select-label" hidden>
                Exact active phone enrollment
                <select id="routine-phones-select"></select>
              </label>
              <label class="confirmation-row" for="routine-revoke-confirmation">
                <input id="routine-revoke-confirmation" type="checkbox" />
                I approve revoking this exact phone. FetanAgent will stop accepting its SMS; a new code is needed
                to pair it again.
              </label>
              <button id="routine-revoke-button" type="button" disabled>Revoke this phone</button>
              <p class="request-meta" id="routine-revoke-status" role="status"></p>
            </div>
          </details>
        </section>

        <section class="review-section" aria-labelledby="execution-approvals-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">One deposit at a time</p>
              <h2 id="execution-approvals-title">Verified deposits awaiting approval</h2>
            </div>
            <button class="secondary" id="execution-approvals-refresh" type="button">
              Refresh queue
            </button>
          </div>
          <p class="receipt-label">
            Approving one verified 25 ETB payment lets the paired Windows companion execute
            that deposit only. A second approval waits until the first finishes or is reconciled.
            This does not activate execution by itself.
          </p>
          <p class="request-meta" id="execution-approvals-status" role="status">
            Sign in to check the approval queue.
          </p>
          <div id="execution-approvals-list"></div>
        </section>

        <section class="review-section pilot-section" aria-labelledby="pilot-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Approved fixed private pilot</p>
              <h2 id="pilot-title">TeleBirr five-Player pilot</h2>
            </div>
            <button class="secondary" id="pilot-refresh-button" type="button">Refresh status</button>
          </div>
          <p class="receipt-label">
            Fixed contract: TeleBirr only, exactly five currently eligible KemerBet Players,
            25 ETB maximum per deposit and Player, 125 ETB total, five permanent reservations,
            and exactly twelve hours. Customer membership is derived from the selected Player owners
            inside PostgreSQL; no customer UUID or credential is entered here.
          </p>
          <p class="pilot-warning">
            Prepare and arm configure a dormant dry run only. They do not enable payment
            verification, settlement, the executor, or a KemerBet final action.
          </p>
          <p class="request-meta" id="pilot-readiness">Loading eligible Players…</p>
          <div class="request-list" id="pilot-candidate-list"></div>
          <form id="pilot-prepare-form">
            <label class="confirmation-row" for="pilot-confirmation">
              <input id="pilot-confirmation" name="confirmation" type="checkbox" />
              I approve this exact fixed twelve-hour TeleBirr cohort and understand it remains
              financially disabled after preparation.
            </label>
            <button id="pilot-prepare-button" type="submit" disabled>Prepare fixed pilot</button>
          </form>
          <div class="pilot-status" id="pilot-status" hidden>
            <h3>Current pilot status</h3>
            <dl id="pilot-status-facts"></dl>
            <div class="review-actions">
              <button id="pilot-arm-button" type="button">Arm dry-run configuration</button>
              <button class="danger" id="pilot-stop-button" type="button">Emergency stop</button>
            </div>
            <label for="pilot-stop-reason">Emergency-stop reason</label>
            <select id="pilot-stop-reason">
              <option value="owner_stop">Owner stop</option>
              <option value="provider_incident">Provider incident</option>
              <option value="parser_drift">Parser drift</option>
              <option value="execution_uncertainty">Execution uncertainty</option>
              <option value="cap_review">Cap review</option>
              <option value="pilot_complete">Pilot complete</option>
            </select>
          </div>
          <div class="device-pairing" aria-labelledby="telebirr-device-pairing-title">
            <p class="status-ok">Database-free Android enrollment</p>
            <h3 id="telebirr-device-pairing-title">TeleBirr verifier phone pairing</h3>
            <p class="receipt-label">
              Create one twelve-hour package for the dedicated Android phone only after the pilot
              is armed in dry-run. The package can enroll one device; it cannot poll assignments,
              verify a deposit, settle, execute, or move money.
            </p>
            <p class="pilot-warning">
              Copy this directly to the phone. Do not send it through Telegram, chat, email,
              screenshots, issue comments, or logs. A lost response is reconciled with the same
              request ID and cannot create a second package.
            </p>
            <p class="request-meta" id="telebirr-device-pairing-status">
              Sign in to check pairing readiness.
            </p>
            <form id="telebirr-device-pairing-form">
              <label class="confirmation-row" for="telebirr-device-pairing-confirmation">
                <input id="telebirr-device-pairing-confirmation" type="checkbox" />
                I approve one pairing-only package for the dedicated Android phone. Assignment
                polling and money movement remain disabled.
              </label>
              <button id="telebirr-device-pairing-button" type="submit" disabled>
                Create one-use pairing package
              </button>
            </form>
            <div class="pairing-receipt" id="telebirr-device-pairing-receipt" hidden>
              <p class="receipt-label">One-use package (sensitive until it expires)</p>
              <output class="pairing-package" id="telebirr-device-pairing-package"></output>
              <div class="review-actions">
                <button id="telebirr-device-pairing-copy-button" type="button">Copy package</button>
                <button class="secondary" id="telebirr-device-pairing-clear-button" type="button">
                  Clear from page
                </button>
              </div>
            </div>
          </div>
        </section>

        <section class="review-section" aria-labelledby="receiver-change-review-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Read-only financial review</p>
              <h2 id="receiver-change-review-title">TeleBirr receiver-change cases</h2>
            </div>
            <button class="secondary" id="receiver-change-review-refresh" type="button">Refresh</button>
          </div>
          <p class="receipt-label">
            Submissions fenced because a receiving wallet changed during a displayed
            one-hour instruction. A case is not proof of payment. Inspect official provider evidence
            separately before any audited resolution; this page cannot credit, refund, or retry.
          </p>
          <div class="request-list" id="receiver-change-review-list"></div>
          <button class="secondary" id="receiver-change-review-older" type="button" hidden>
            Older cases
          </button>
        </section>

        <section class="review-section" aria-labelledby="deposit-intake-title">
          <div class="panel-heading">
            <div>
              <p class="status-ok">Read-only dry run</p>
              <h2 id="deposit-intake-title">Dry-run deposit intake</h2>
            </div>
          </div>
          <p class="receipt-label">
            These are customer-entered CBE Birr intents and protected references only. Nothing here
            is verified, credited, sent to KemerBet, or eligible for execution. Redacted fixture
            assessments below are advisory simulations, never provider evidence.
          </p>
          <div class="request-list" id="deposit-intake-list"></div>
        </section>
          </div>
        </div>
      </section>

      <p class="notice" id="notice" role="status" aria-live="polite"></p>
      <footer>${footer}</footer>
    </main>
    <script type="module" src="/owner/app.js"></script>
  </body>
</html>
`;
}

export const OWNER_DASHBOARD_CSS = `:root {
  color: #173039;
  background: #f4f8f8;
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-synthesis: none;
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: linear-gradient(160deg, #eaf5f2 0, #f7fafb 38%, #f4f8f8 100%); }
button, input, select { font: inherit; }
.shell { width: min(1320px, calc(100% - 48px)); margin: 0 auto; padding: 36px 0 48px; }
header { margin-bottom: 24px; }
.eyebrow, .status-ok { color: #087d71; font-size: 0.76rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase; }
h1 { margin: 6px 0 8px; font-size: clamp(2.2rem, 5vw, 3.4rem); line-height: 1.05; letter-spacing: -0.045em; }
h2 { margin: 0 0 18px; font-size: 1.3rem; letter-spacing: -0.02em; }
.lede, footer, .receipt-label { color: #51656d; line-height: 1.55; }
.panel { border: 1px solid #dbe5e8; border-radius: 20px; background: #fff; padding: 28px; box-shadow: 0 16px 48px rgba(27, 55, 61, 0.07); }
#login-panel { max-width: 480px; margin: 0 auto; }
.panel-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; }
.owner-heading { align-items: center; }
.owner-heading > div { min-width: 0; }
.owner-heading h2 { margin-bottom: 3px; font-size: 1.65rem; }
.owner-heading .receipt-label { margin: 0; }
.owner-workspace { display: grid; grid-template-columns: 218px minmax(0, 1fr); align-items: start; gap: 24px; margin-top: 24px; }
.owner-navigation { position: sticky; top: 20px; display: grid; gap: 5px; padding: 14px; border: 1px solid #dbe5e8; border-radius: 16px; background: #f8fbfb; }
.owner-navigation-label { margin: 4px 12px 8px; color: #6b8087; font-size: .68rem; font-weight: 800; letter-spacing: .14em; }
.owner-navigation-label:not(:first-child) { margin-top: 14px; padding-top: 14px; border-top: 1px solid #dbe5e8; }
.owner-navigation button { width: 100%; min-height: 44px; padding: 11px 13px; border-radius: 10px; color: #29444b; background: transparent; text-align: left; font-weight: 720; }
.owner-navigation button:hover { background: #e9f2f0; }
.owner-navigation button[data-active="true"] { color: #075f55; background: #d9efea; }
.owner-workspace-content { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.owner-view-intro { padding: 2px 4px 8px; }
.owner-view-intro .eyebrow { margin: 0 0 6px; }
.owner-view-intro h3 { margin: 0 0 5px; font-size: clamp(1.55rem, 3vw, 2rem); letter-spacing: -.035em; }
.owner-view-intro p:last-child { margin: 0; color: #51656d; }
.owner-view-intro { order: -1; }
section[aria-labelledby="system-overview-title"],
section[aria-labelledby="business-metrics-title"],
section[aria-labelledby="routine-processing-title"] { order: 0; }
section[aria-labelledby="receiver-sms-old-title"],
section[aria-labelledby="receiver-sms-inbox-title"],
section[aria-labelledby="execution-readiness-title"],
section[aria-labelledby="support-contact-title"] { order: 1; }
section[aria-labelledby="telebirr-fast-alert-title"],
section[aria-labelledby="execution-approvals-title"],
section[aria-labelledby="receiver-title"],
section[aria-labelledby="withdrawal-contact-title"] { order: 2; }
section[aria-labelledby="receiver-change-review-title"],
section[aria-labelledby="pilot-title"],
section[aria-labelledby="platform-play-title"] { order: 3; }
section[aria-labelledby="kemerbet-companion-title"],
section[aria-labelledby="kemerbet-readiness-cohort-title"],
section[aria-labelledby="kemerbet-signin-title"] { order: 4; }
section[aria-labelledby="deposit-intake-title"] { order: 5; }
.owner-control-directory { order: 3; }
.owner-referral-actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 14px; }
.owner-referral-actions button { flex: 1 1 170px; }
.owner-advanced-group { order: 1; border: 1px solid #dbe5e8; border-radius: 16px; background: #f8fbfb; padding: 18px; }
.owner-advanced-group > summary { cursor: pointer; color: #173039; font-size: 1.06rem; font-weight: 800; }
.owner-advanced-group > .receipt-label { margin: 12px 0; }
.owner-advanced-group > .review-section { margin-top: 12px; }
.owner-eligible-players { margin-top: 18px; border-top: 1px solid #dbe5e8; padding-top: 16px; }
.owner-eligible-players > summary { cursor: pointer; color: #29444b; font-weight: 800; }
.owner-control-directory > .receipt-label { margin-top: -8px; }
.owner-control-group { margin-top: 24px; }
.owner-control-group h3 { margin: 0 0 12px; font-size: 1rem; }
.owner-control-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.owner-control-link { display: grid; gap: 6px; align-content: start; min-width: 0; min-height: 124px; border: 1px solid #dbe5e8; border-radius: 12px; background: #fbfdfd; color: #173039; padding: 15px; text-align: left; }
.owner-control-link:hover { border-color: #087d71; background: #f0f9f6; }
.owner-control-label { font-size: 1rem; font-weight: 800; }
.owner-control-effect { color: #075f55; font-size: .76rem; font-weight: 800; }
.owner-control-description { color: #51656d; font-size: .83rem; font-weight: 500; line-height: 1.45; }
.owner-attention { border-left: 4px solid #087d71; border-radius: 8px; background: #f0f9f6; padding: 12px 14px; color: #173039; font-weight: 700; line-height: 1.5; }
.owner-alert-list { display: grid; gap: 10px; margin-top: 12px; }
.owner-alert { border: 1px solid #e7d29b; border-left: 4px solid #bb7619; border-radius: 10px; background: #fffaf0; padding: 12px 14px; }
.owner-alert[data-severity="critical"] { border-color: #ebc5c5; border-left-color: #b83a43; background: #fff5f5; }
.owner-alert h3 { margin: 0 0 4px; font-size: 1rem; }
.owner-alert p { margin: 0; color: #435960; line-height: 1.45; }
.owner-alert .request-meta { margin-top: 7px; }
.owner-alert button { margin-top: 10px; padding: 8px 11px; font-size: .85rem; }
form { display: grid; gap: 10px; }
label { color: #2d4951; font-size: 0.9rem; font-weight: 700; }
input, select { width: 100%; border: 1px solid #c8d6db; border-radius: 10px; color: #173039; background: #fff; padding: 12px 14px; }
input:focus, select:focus, button:focus, a:focus { outline: 3px solid rgba(8, 125, 113, 0.3); outline-offset: 2px; }
button, .actions a { border: 0; border-radius: 10px; color: #fff; background: #087d71; padding: 12px 16px; font-weight: 800; cursor: pointer; text-align: center; text-decoration: none; }
form button { margin-top: 8px; }
button.secondary { color: #25444b; background: #eaf1f2; }
button.danger { color: #9d2731; background: #fce9e9; }
button:disabled { cursor: not-allowed; opacity: 0.55; }
.receipt { margin-top: 22px; border-top: 1px solid #dbe5e8; padding-top: 20px; }
.review-section { border: 1px solid #dbe5e8; border-radius: 16px; background: #fff; padding: 22px; }
.cbe-bank-manual-history-toggle { width: 100%; margin-top: 14px; }
#cbe-bank-manual-history { margin-top: 14px; }
#cbe-bank-manual-history[hidden] { display: none; }
.request-list { display: grid; gap: 14px; margin-top: 16px; }
.request-card { border: 1px solid #dbe5e8; border-radius: 12px; background: #fbfdfd; padding: 16px; }
.request-card h3 { margin: 0 0 6px; font-size: 1rem; overflow-wrap: anywhere; }
.overview-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 16px 0; }
.overview-grid > div { min-width: 0; border: 1px solid #dbe5e8; border-radius: 10px; background: #fbfdfd; padding: 12px; }
.overview-grid dt { color: #60757e; font-size: .76rem; line-height: 1.35; }
.overview-grid dd { margin: 6px 0 0; color: #173039; font-weight: 800; overflow-wrap: anywhere; }
.business-periods { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.business-periods button { width: auto; min-width: 100px; }
.business-periods button[aria-pressed="true"] { color: #075f55; background: #d9efea; }
.owner-users-search { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; margin: 16px 0; }
.owner-users-search label { flex-basis: 100%; }
.owner-users-search input { flex: 1 1 220px; min-width: 0; }
.owner-users-search button { width: auto; }
.owner-users-list { display: grid; gap: 10px; }
.owner-users-list .transaction-facts { margin-bottom: 0; }
.waiting-badge { display: inline-block; margin-left: 8px; border-radius: 99px; background: #fcd34d; color: #211b0e; padding: 3px 9px; font-size: .72rem; vertical-align: middle; letter-spacing: 0; }
.sms-inbox-filters { grid-template-columns: repeat(2, minmax(0, 1fr)) auto; align-items: end; gap: 10px; margin-top: 14px; }
.sms-inbox-filters > div { display: grid; gap: 6px; min-width: 0; }
.sms-inbox-filters button { margin-top: 0; white-space: nowrap; }
.transaction-facts { display: grid; grid-template-columns: max-content 1fr; gap: 5px 12px; margin: 12px 0 0; font-size: .86rem; }
.transaction-facts dt { color: #60757e; }
.transaction-facts dd { margin: 0; overflow-wrap: anywhere; }
.transactions-more { margin-top: 16px; width: 100%; }
.request-meta { margin: 0; color: #60757e; font-size: 0.82rem; }
.review-actions { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-top: 14px; }
.review-actions.single-action { grid-template-columns: 1fr; }
.review-actions button { padding: 10px 12px; font-size: 0.83rem; }
.submitted-payment-actions { display: grid; gap: 10px; margin-top: 14px; }
.submitted-payment-actions .manual-completion-form { margin-top: 0; }
.submitted-payment-actions > button { justify-self: start; }
.expired-payment-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; }
.expired-payment-actions .manual-completion-form { display: block; margin: 0; padding: 0; border: 0; background: none; }
.expired-payment-actions button, .expired-payment-actions .manual-completion-form button { margin: 0; padding: 10px 12px; font-size: .83rem; }
.manual-completion-form { display: grid; gap: 12px; margin-top: 16px; padding: 14px; border: 1px solid #b8ded6; border-radius: 10px; background: #f0f9f6; }
.manual-completion-form > label:not(.confirmation-row) { display: grid; gap: 6px; }
.manual-completion-form button { justify-self: start; }
.empty-state { color: #60757e; }
.pilot-warning { border-left: 3px solid #d69b20; color: #755313; background: #fff7e6; padding: 12px 14px; line-height: 1.5; }
.confirmation-row { display: grid; grid-template-columns: auto 1fr; align-items: start; gap: 10px; margin-top: 16px; line-height: 1.5; }
.confirmation-row input { width: auto; margin-top: 4px; }
.pilot-choice { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 12px; }
.pilot-choice input { width: auto; }
.pilot-status { margin-top: 20px; border: 1px solid #b8ded6; border-radius: 12px; background: #f0f9f6; padding: 16px; }
.pilot-status h3 { margin-top: 0; }
.pilot-status dl { display: grid; grid-template-columns: minmax(150px, auto) 1fr; gap: 8px 14px; }
.pilot-status dt { color: #60757e; }
.pilot-status dd { margin: 0; overflow-wrap: anywhere; }
.device-pairing { margin-top: 24px; border: 1px solid #b8ded6; border-radius: 12px; background: #f0f9f6; padding: 16px; }
.device-pairing h3 { margin-top: 0; }
.device-pairing summary { cursor: pointer; color: #173039; font-weight: 800; }
.device-pairing[open] summary { margin-bottom: 12px; }
.pairing-receipt { margin-top: 18px; }
.pairing-package { display: block; max-height: 180px; overflow: auto; border: 1px solid #c8d6db; border-radius: 10px; background: #fff; padding: 12px; color: #29444b; overflow-wrap: anywhere; user-select: all; }
.kemerbet-session { margin-top: 24px; border: 1px solid #b8ded6; border-radius: 12px; background: #f0f9f6; padding: 16px; }
.kemerbet-session h3 { margin-top: 0; }
#kemerbet-session-canvas { width: 100%; height: auto; margin-top: 16px; border: 1px solid #3f3f46; border-radius: 10px; background: #000; cursor: crosshair; }
#kemerbet-session-canvas:focus { outline: 3px solid rgba(103, 232, 249, 0.55); outline-offset: 2px; }
output { display: block; overflow-wrap: anywhere; border-radius: 10px; color: #13574f; background: #e8f5f1; padding: 14px; }
.actions { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 12px; }
.companion-actions { grid-template-columns: repeat(2, 1fr); }
.actions a.secondary-link { color: #25444b; background: #eaf1f2; }
.companion-steps { color: #39545b; line-height: 1.65; padding-left: 24px; }
.notice { min-height: 24px; color: #9d6418; font-weight: 700; }
footer { margin-top: 30px; font-size: 0.85rem; }
[hidden] { display: none !important; }
@media (max-width: 900px) {
  .owner-workspace { grid-template-columns: minmax(0, 1fr); }
  .overview-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .owner-navigation { position: sticky; top: 0; z-index: 2; display: flex; min-width: 0; max-width: 100%; overflow-x: auto; white-space: nowrap; }
  .owner-navigation-label { display: none; }
  .owner-navigation button { width: auto; flex: 0 0 auto; }
}
@media (max-width: 640px) {
  .shell { width: min(540px, calc(100% - 20px)); padding-top: 22px; }
  .panel { padding: 16px; }
  .owner-heading { align-items: flex-start; }
  .owner-heading h2 { font-size: 1.4rem; }
  .owner-heading .receipt-label { display: none; }
  .owner-workspace { gap: 18px; margin-top: 20px; }
  .review-section { padding: 16px; }
  .owner-control-grid { grid-template-columns: 1fr; }
  .owner-control-link { min-height: 0; }
  .actions, .review-actions, .companion-actions, .sms-inbox-filters { grid-template-columns: 1fr; }
  .panel-heading { gap: 12px; }
  .panel-heading .secondary { flex: 0 0 auto; }
}
`;

export const OWNER_DASHBOARD_JAVASCRIPT = `const loginPanel = document.querySelector('#login-panel');
const ownerPanel = document.querySelector('#owner-panel');
const ownerViewEyebrow = document.querySelector('#owner-view-eyebrow');
const ownerViewTitle = document.querySelector('#owner-view-title');
const ownerViewDescription = document.querySelector('#owner-view-description');
const ownerViews = {
  home: {
    title: 'Overview',
    description: 'See customer activity, confirmed credits, and service health.',
    sections: ['business-metrics-title', 'system-overview-title'],
  },
  users: {
    title: 'Users',
    description: 'Find bot users by Telegram ID and review their saved Player ID and confirmed credits.',
    sections: ['owner-users-title'],
  },
  referrals: {
    title: 'Referrals',
    description: 'Review manual reward credits and set the reward for future invites.',
    sections: ['owner-referrals-title'],
  },
  sms: {
    title: 'SMS',
    description: 'Check signed incoming payment SMS and safely record payments resolved outside FetanAgent.',
    sections: ['receiver-sms-inbox-title', 'receiver-change-review-title'],
  },
  submitted: {
    title: 'Submitted payments',
    description: 'Review customer submissions, copy the Player ID, and see pending, approved, and rejected outcomes.',
    sections: ['receiver-sms-old-title', 'cbe-bank-manual-title', 'telebirr-fast-alert-title'],
  },
  methods: {
    title: 'Payment methods',
    description: 'Check each receiver and control TeleBirr, CBE Birr, and CBE Bank deposits.',
    sections: ['payment-methods-title', 'receiver-title'],
  },
  players: {
    title: 'Players',
    description: 'Review Player IDs, ownership, and deposit eligibility.',
    sections: ['player-review-title', 'player-association-title', 'player-eligibility-title'],
  },
  system: {
    title: 'Settings',
    description: 'Manage automatic processing, customer links, and Companion sign-in.',
    sections: ['routine-processing-title', 'kemerbet-signin-title', 'support-contact-title', 'withdrawal-contact-title', 'platform-play-title'],
  },
  advanced: {
    title: 'Advanced tools',
    description: 'Open setup, recovery, or pilot controls only when you need them.',
    sections: ['kemerbet-companion-title', 'execution-readiness-title', 'execution-approvals-title', 'pilot-title', 'kemerbet-readiness-cohort-title', 'deposit-intake-title'],
  },
  controls: {
    title: 'All controls',
    description: 'Find a specific Owner control by task.',
    sections: ['owner-controls-title'],
  },
};
const advancedGroupBySection = new Map();
const advancedGroupElements = [];
const advancedContainer = document.querySelector('.owner-workspace-content');
for (const group of [
  {
    title: 'Windows Companion setup',
    description: 'Connection, pairing, and signed read-only KemerBet lookup.',
    sections: ['kemerbet-companion-title'],
  },
  {
    title: 'Pilot and diagnostic tools',
    description: 'Older fixed-cohort and one-deposit controls, plus read-only diagnostics.',
    sections: ['execution-readiness-title', 'execution-approvals-title', 'pilot-title', 'kemerbet-readiness-cohort-title', 'deposit-intake-title'],
  },
]) {
  const disclosure = document.createElement('details');
  disclosure.className = 'owner-advanced-group';
  const summary = document.createElement('summary');
  summary.textContent = group.title;
  const description = document.createElement('p');
  description.className = 'receipt-label';
  description.textContent = group.description;
  disclosure.append(summary, description);
  for (const label of group.sections) {
    const section = document.querySelector('section[aria-labelledby="' + label + '"]');
    disclosure.append(section);
    advancedGroupBySection.set(label, disclosure);
  }
  advancedContainer.append(disclosure);
  advancedGroupElements.push(disclosure);
}
function showOwnerView(view, focusHeading = false) {
  const selectedView = Object.hasOwn(ownerViews, view) ? view : 'home';
  for (const [name, details] of Object.entries(ownerViews)) {
    const selected = name === selectedView;
    const navigation = document.querySelector('#owner-nav-' + name);
    navigation.dataset.active = selected ? 'true' : 'false';
    navigation.setAttribute?.('aria-current', selected ? 'page' : 'false');
    for (const label of details.sections) {
      document.querySelector('section[aria-labelledby="' + label + '"]').hidden = !selected;
    }
  }
  for (const group of advancedGroupElements) group.hidden = selectedView !== 'advanced';
  const details = ownerViews[selectedView];
  ownerViewEyebrow.textContent = selectedView === 'home' ? 'HOME' : 'OWNER WORKSPACE';
  ownerViewTitle.textContent = details.title;
  ownerViewDescription.textContent = details.description;
  if (focusHeading) ownerViewTitle.focus();
  if (selectedView === 'sms' && accessToken) void loadReceiverSmsInbox(true);
  if (selectedView === 'home' && focusHeading && accessToken) void loadBusinessMetrics();
  if (selectedView === 'users' && accessToken) void loadOwnerUsers(true);
  if (selectedView === 'referrals' && accessToken) void loadOwnerReferrals();
  if (selectedView === 'submitted' && focusHeading && accessToken &&
      !cbeBankManualHistory.hidden)
    void loadCbeBankManualCredits();
  if (selectedView === 'system' && accessToken) void loadKemerbetSignin();
}
for (const view of Object.keys(ownerViews)) {
  document.querySelector('#owner-nav-' + view).addEventListener('click', () => showOwnerView(view, true));
}
function openOwnerControl(view, sectionId, focusId = sectionId) {
  if (!Object.hasOwn(ownerViews, view) || !ownerViews[view].sections.includes(sectionId)) return;
  showOwnerView(view);
  const advancedGroup = advancedGroupBySection.get(sectionId);
  if (advancedGroup) advancedGroup.open = true;
  const target = document.querySelector('#' + focusId);
  if (!target) return;
  const disclosure = target.closest?.('details');
  if (disclosure) disclosure.open = true;
  target.tabIndex = -1;
  target.focus();
  target.scrollIntoView?.({ block: 'start' });
}
document.querySelector('#owner-control-directory').addEventListener('click', (event) => {
  const button = event.target?.closest?.('button[data-owner-control-view]');
  if (!button) return;
  openOwnerControl(button.dataset.ownerControlView, button.dataset.ownerControlSection,
    button.dataset.ownerControlFocus || button.dataset.ownerControlSection);
});
showOwnerView('home');
const loginForm = document.querySelector('#login-form');
const passwordInput = document.querySelector('#password');
const logoutButton = document.querySelector('#logout-button');
const ownerSessionStatus = document.querySelector('#owner-session-status');
const ownerSessionWarning = document.querySelector('#owner-session-warning');
const ownerSessionWarningText = document.querySelector('#owner-session-warning-text');
const ownerStaySignedIn = document.querySelector('#owner-stay-signed-in');
const systemOverviewRefresh = document.querySelector('#system-overview-refresh');
const systemOverviewStatus = document.querySelector('#system-overview-status');
const systemOverviewAttention = document.querySelector('#system-overview-attention');
const systemOverviewAlerts = document.querySelector('#system-overview-alerts');
const systemOverviewPauses = document.querySelector('#system-overview-pauses');
const systemOverviewFacts = document.querySelector('#system-overview-facts');
const systemOverviewCompanion = document.querySelector('#system-overview-companion');
const systemOverviewKemerbetSession = document.querySelector('#system-overview-kemerbet-session');
const systemOverviewTelebirrPhone = document.querySelector('#system-overview-telebirr-phone');
const systemOverviewCbePhone = document.querySelector('#system-overview-cbe-phone');
const systemOverviewQueuedSms = document.querySelector('#system-overview-queued-sms');
const systemOverviewOpenSystem = document.querySelector('#system-overview-open-system');
const businessMetricsRefresh = document.querySelector('#business-metrics-refresh');
const businessMetricsFacts = document.querySelector('#business-metrics-facts');
const businessMetricsManual = document.querySelector('#business-metrics-manual');
const businessMetricsStatus = document.querySelector('#business-metrics-status');
const businessPeriodButtons = ['today', 'week', 'month'].map((period) =>
  document.querySelector('[data-business-period="' + period + '"]'));
const ownerUsersRefresh = document.querySelector('#owner-users-refresh');
const ownerUsersSearchForm = document.querySelector('#owner-users-search-form');
const ownerUsersSearch = document.querySelector('#owner-users-search');
const ownerUsersClear = document.querySelector('#owner-users-clear');
const ownerUsersStatus = document.querySelector('#owner-users-status');
const ownerUsersList = document.querySelector('#owner-users-list');
const ownerUsersMore = document.querySelector('#owner-users-more');
const ownerReferralsRefresh = document.querySelector('#owner-referrals-refresh');
const ownerReferralsFacts = document.querySelector('#owner-referrals-facts');
const ownerReferralsStatus = document.querySelector('#owner-referrals-status');
const ownerReferralsList = document.querySelector('#owner-referrals-list');
const ownerReferralsFilter = document.querySelector('#owner-referrals-filter');
const ownerReferralsMore = document.querySelector('#owner-referrals-more');
const ownerReferralsSettingForm = document.querySelector('#owner-referrals-setting-form');
const ownerReferralsReward = document.querySelector('#owner-referrals-reward');
const ownerReferralsSave = document.querySelector('#owner-referrals-save');
const ownerReferralsToggle = document.querySelector('#owner-referrals-toggle');
const ownerReferralsEnabledStatus = document.querySelector('#owner-referrals-enabled-status');
let ownerReferralsLoadGeneration = 0;
let ownerReferralHistoryLoadGeneration = 0;
let ownerReferralHistoryCursor = null;
let ownerReferralsBusy = false;
let ownerReferralsEnabled = null;
let latestBusinessMetrics;
let selectedBusinessPeriod = 'today';
let businessMetricsLoadGeneration = 0;
let ownerUsersLoadGeneration = 0;
let ownerUsersOffset = 0;
let ownerUsersAppliedSearch = null;
let systemOverviewLoadGeneration = 0;
let systemOverviewPollTimer;
let latestDeviceHealth = null;
let latestHomeDepositAvailability = null;
let latestSystemOverview;
const telebirrFastAlertStatus = document.querySelector('#telebirr-fast-alert-status');
const receiverSmsOldBadge = document.querySelector('#receiver-sms-old-badge');
const receiverSmsOldStatus = document.querySelector('#receiver-sms-old-status');
const receiverSmsOldList = document.querySelector('#receiver-sms-old-list');
const receiverSmsOldRefresh = document.querySelector('#receiver-sms-old-refresh');
const manualPaymentStatusFilter = document.querySelector('#manual-payment-status-filter');
const manualPaymentMore = document.querySelector('#manual-payment-more');
const onewinPaymentReviews = document.querySelector('#onewin-payment-reviews');
const onewinPaymentReviewsStatus = document.querySelector('#onewin-payment-reviews-status');
const onewinPaymentReviewsList = document.querySelector('#onewin-payment-reviews-list');
const onewinPaymentReviewsRefresh = document.querySelector('#onewin-payment-reviews-refresh');
const onewinPaymentReviewsMore = document.querySelector('#onewin-payment-reviews-more');
const cbeBankManualForm = document.querySelector('#cbe-bank-manual-form');
const cbeBankManualSubmit = document.querySelector('#cbe-bank-manual-submit');
const cbeBankManualRefresh = document.querySelector('#cbe-bank-manual-refresh');
const cbeBankManualStatus = document.querySelector('#cbe-bank-manual-status');
const cbeBankManualList = document.querySelector('#cbe-bank-manual-list');
const cbeBankManualHistory = document.querySelector('#cbe-bank-manual-history');
const cbeBankManualHistoryToggle = document.querySelector('#cbe-bank-manual-history-toggle');
let cbeBankManualBusy = false;
let cbeBankManualLoadGeneration = 0;
const receiverSmsInboxRefresh = document.querySelector('#receiver-sms-inbox-refresh');
const receiverSmsInboxFilters = document.querySelector('#receiver-sms-inbox-filters');
const receiverSmsInboxProviderFilter = document.querySelector('#receiver-sms-inbox-provider-filter');
const receiverSmsInboxStatusFilter = document.querySelector('#receiver-sms-inbox-status-filter');
const receiverSmsInboxClear = document.querySelector('#receiver-sms-inbox-clear');
const receiverSmsInboxStatus = document.querySelector('#receiver-sms-inbox-status');
const receiverSmsInboxList = document.querySelector('#receiver-sms-inbox-list');
const receiverSmsInboxMore = document.querySelector('#receiver-sms-inbox-more');
let receiverSmsOldLoadGeneration = 0;
let receiverSmsOldBusy = false;
let manualPaymentOffset = 0;
let cbeBankSubmittedOffset = 0;
let submittedPaymentShown = 0;
let onewinPaymentReviewsOffset = 0;
let onewinPaymentReviewsLoadGeneration = 0;
let onewinPaymentReviewsBusy = false;
let receiverSmsInboxOffset = 0;
let receiverSmsInboxLoadGeneration = 0;
let receiverSmsInboxAppliedFilters = {
  provider: 'all', status: 'all',
};
let manualReceiverAccounts = [];
const supportContactForm = document.querySelector('#support-contact-form');
const kemerbetSigninForm = document.querySelector('#kemerbet-signin-form');
const kemerbetSigninUsername = document.querySelector('#kemerbet-signin-username');
const kemerbetSigninPassword = document.querySelector('#kemerbet-signin-password');
const kemerbetSigninStatus = document.querySelector('#kemerbet-signin-status');
const kemerbetSigninSave = document.querySelector('#kemerbet-signin-save');
const supportContactUsername = document.querySelector('#support-contact-username');
const supportContactConfirmation = document.querySelector('#support-contact-confirmation');
const supportContactSave = document.querySelector('#support-contact-save');
const supportContactClear = document.querySelector('#support-contact-clear');
const supportContactRefresh = document.querySelector('#support-contact-refresh');
const supportContactSaved = document.querySelector('#support-contact-saved');
const supportContactPreview = document.querySelector('#support-contact-preview');
const supportContactLink = document.querySelector('#support-contact-link');
const supportContactFeedback = document.querySelector('#support-contact-feedback');
const withdrawalContactForm = document.querySelector('#withdrawal-contact-form');
const withdrawalContactUsername = document.querySelector('#withdrawal-contact-username');
const withdrawalContactConfirmation = document.querySelector('#withdrawal-contact-confirmation');
const withdrawalContactSave = document.querySelector('#withdrawal-contact-save');
const withdrawalContactClear = document.querySelector('#withdrawal-contact-clear');
const withdrawalContactRefresh = document.querySelector('#withdrawal-contact-refresh');
const withdrawalContactSaved = document.querySelector('#withdrawal-contact-saved');
const withdrawalContactPreview = document.querySelector('#withdrawal-contact-preview');
const withdrawalContactLink = document.querySelector('#withdrawal-contact-link');
const withdrawalContactFeedback = document.querySelector('#withdrawal-contact-feedback');
const platformPlayForm = document.querySelector('#platform-play-form');
const platformPlayPlatform = document.querySelector('#platform-play-platform');
const platformPlayUrl = document.querySelector('#platform-play-url');
const platformPlayConfirmation = document.querySelector('#platform-play-confirmation');
const platformPlaySave = document.querySelector('#platform-play-save');
const platformPlayClear = document.querySelector('#platform-play-clear');
const platformPlayRefresh = document.querySelector('#platform-play-refresh');
const platformPlaySaved = document.querySelector('#platform-play-saved');
const platformPlayPreview = document.querySelector('#platform-play-preview');
const platformPlayLink = document.querySelector('#platform-play-link');
const platformPlayFeedback = document.querySelector('#platform-play-feedback');
const notice = document.querySelector('#notice');
const refreshRequestsButton = document.querySelector('#refresh-requests-button');
const playerRequestList = document.querySelector('#player-request-list');
const playerAssociationList = document.querySelector('#player-association-list');
const playerEligibilityList = document.querySelector('#player-eligibility-list');
const playerEligibilityCurrent = document.querySelector('#player-eligibility-current');
const playerEligibilityCurrentSummary = document.querySelector('#player-eligibility-current-summary');
const playerEligibilityCurrentList = document.querySelector('#player-eligibility-current-list');
const kemerbetReadinessCohortForm = document.querySelector('#kemerbet-readiness-cohort-form');
const kemerbetReadinessCohortConfirmation = document.querySelector('#kemerbet-readiness-cohort-confirmation');
const kemerbetReadinessCohortButton = document.querySelector('#kemerbet-readiness-cohort-button');
const kemerbetReadinessCohortStatus = document.querySelector('#kemerbet-readiness-cohort-status');
const receiverList = document.querySelector('#receiver-list');
const paymentMethodsList = document.querySelector('#payment-methods-list');
const paymentMethodsFeedback = document.querySelector('#payment-methods-feedback');
const paymentMethodsRefresh = document.querySelector('#payment-methods-refresh');
const depositAvailabilityStatus = document.querySelector('#deposit-availability-status');
const depositAvailabilityToggle = document.querySelector('#deposit-availability-toggle');
let depositAvailability = null;
const onewinRouteCard = document.querySelector('#onewin-route-card');
const onewinRouteStatus = document.querySelector('#onewin-route-status');
const onewinRouteToggle = document.querySelector('#onewin-route-toggle');
const onewinRouteRefresh = document.querySelector('#onewin-route-refresh');
let onewinRouteControl = null;
let onewinRouteBusy = false;
const kemerbetRouteCard = document.querySelector('#kemerbet-route-card');
const kemerbetRouteStatus = document.querySelector('#kemerbet-route-status');
const kemerbetRouteToggle = document.querySelector('#kemerbet-route-toggle');
const kemerbetRouteRefresh = document.querySelector('#kemerbet-route-refresh');
let kemerbetRouteControl = null;
let kemerbetRouteBusy = false;
const receiverForm = document.querySelector('#receiver-form');
const receiverDisplayNameForm = document.querySelector('#receiver-display-name-form');
const receiverDisplayNameStatus = document.querySelector('#receiver-display-name-status');
const receiverDisplayNameSubmit = document.querySelector('#receiver-display-name-submit');
const receiverCustomerName = document.querySelector('#receiver-customer-name');
const receiverFeedback = document.querySelector('#receiver-feedback');
const receiverRefreshButton = document.querySelector('#receiver-refresh-button');
const receiverAccountReference = document.querySelector('#receiver-account-reference');
const receiverAccountReferenceLabel = document.querySelector('#receiver-account-reference-label');
const receiverConfirmation = document.querySelector('#receiver-confirmation');
const receiverConfirmationText = document.querySelector('#receiver-confirmation-text');
const cbeUpgradeForm = document.querySelector('#cbe-upgrade-form');
const cbeUpgradePhone = document.querySelector('#cbe-upgrade-phone');
const cbeUpgradeConfirmation = document.querySelector('#cbe-upgrade-confirmation');
const cbeUpgradeSubmit = document.querySelector('#cbe-upgrade-submit');
const cbeUpgradeStatus = document.querySelector('#cbe-upgrade-status');
const kemerbetAgentProfileList = document.querySelector('#kemerbet-agent-profile-list');
const kemerbetAgentProfileForm = document.querySelector('#kemerbet-agent-profile-form');
const kemerbetAgentProfileConfirmation = document.querySelector('#kemerbet-agent-profile-confirmation');
const kemerbetAgentProfileReason = document.querySelector('#kemerbet-agent-profile-reason');
const kemerbetAgentRefreshButton = document.querySelector('#kemerbet-agent-refresh-button');
const kemerbetAgentProfileStatus = document.querySelector('#kemerbet-agent-profile-status');
const kemerbetSessionStatus = document.querySelector('#kemerbet-session-status');
const kemerbetSessionConfirmation = document.querySelector('#kemerbet-session-confirmation');
const kemerbetSessionStartButton = document.querySelector('#kemerbet-session-start-button');
const kemerbetSessionStopButton = document.querySelector('#kemerbet-session-stop-button');
const kemerbetSessionCanvas = document.querySelector('#kemerbet-session-canvas');
const pilotCandidateList = document.querySelector('#pilot-candidate-list');
const executionReadinessRefresh = document.querySelector('#execution-readiness-refresh');
const executionReadinessStatus = document.querySelector('#execution-readiness-status');
const executionReadinessFacts = document.querySelector('#execution-readiness-facts');
const executionApprovalsRefresh = document.querySelector('#execution-approvals-refresh');
const executionApprovalsStatus = document.querySelector('#execution-approvals-status');
const executionApprovalsList = document.querySelector('#execution-approvals-list');
const routineProcessingRefresh = document.querySelector('#routine-processing-refresh');
const routineProcessingSave = document.querySelector('#routine-processing-save');
const routineProcessingStop = document.querySelector('#routine-processing-stop');
const routineProcessingStatus = document.querySelector('#routine-processing-status');
const routinePhonePairingStatus = document.querySelector('#routine-phone-pairing-status');
const receiverSmsCodeButton = document.querySelector('#receiver-sms-code-button');
const receiverSmsCodeStatus = document.querySelector('#receiver-sms-code-status');
const receiverSmsCodeWrap = document.querySelector('#receiver-sms-code-wrap');
const receiverSmsCodeValue = document.querySelector('#receiver-sms-code-value');
const receiverSmsCodeCopy = document.querySelector('#receiver-sms-code-copy');
const routinePhoneChallengeForm = document.querySelector('#routine-phone-challenge-form');
const routinePhoneChallengeConfirmation = document.querySelector('#routine-phone-challenge-confirmation');
const routinePhoneChallengeButton = document.querySelector('#routine-phone-challenge-button');
const routinePhoneChallengeReceipt = document.querySelector('#routine-phone-challenge-receipt');
const routinePhoneChallengePackage = document.querySelector('#routine-phone-challenge-package');
const routinePhoneChallengeCopy = document.querySelector('#routine-phone-challenge-copy');
const routinePhoneProofForm = document.querySelector('#routine-phone-proof-form');
const routinePhoneProofInput = document.querySelector('#routine-phone-proof-input');
const routinePhoneProofConfirmation = document.querySelector('#routine-phone-proof-confirmation');
const routinePhoneProofButton = document.querySelector('#routine-phone-proof-button');
const routinePhoneEnrollmentStatus = document.querySelector('#routine-phone-enrollment-status');
const routineReceiptConfirmation = document.querySelector('#routine-receipt-confirmation');
const routineReceiptButton = document.querySelector('#routine-receipt-button');
const routineReceiptStatus = document.querySelector('#routine-receipt-status');
const routineReceiptPackageWrap = document.querySelector('#routine-receipt-package-wrap');
const routineReceiptPackage = document.querySelector('#routine-receipt-package');
const routineReceiptCopy = document.querySelector('#routine-receipt-copy');
const routineRevokeConfirmation = document.querySelector('#routine-revoke-confirmation');
const routineRevokeButton = document.querySelector('#routine-revoke-button');
const routineRevokeStatus = document.querySelector('#routine-revoke-status');
const routinePhonesLoadButton = document.querySelector('#routine-phones-load');
const routinePhonesStatus = document.querySelector('#routine-phones-status');
const routinePhonesSelectLabel = document.querySelector('#routine-phones-select-label');
const routinePhonesSelect = document.querySelector('#routine-phones-select');
let routineProcessingLoaded = false;
let routineProcessingBusy = false;
let routineProcessingState;
let routinePhonePairing;
let routinePhonePairingBusy = false;
let routinePhoneProofBusy = false;
let receiverSmsCodeBusy = false;
let routinePhonePairingExpiryTimer;
let routineEnrollmentReceipt;
let routineReceiptBusy = false;
let routineRevokeBusy = false;
let routinePhonesBusy = false;
let routineActivePhones = [];
let pendingRoutinePhoneChallengeRequestId;
let pendingRoutinePhoneProofRequestId;
const pilotReadiness = document.querySelector('#pilot-readiness');
const pilotPrepareForm = document.querySelector('#pilot-prepare-form');
const pilotConfirmation = document.querySelector('#pilot-confirmation');
const pilotPrepareButton = document.querySelector('#pilot-prepare-button');
const pilotRefreshButton = document.querySelector('#pilot-refresh-button');
const pilotStatusPanel = document.querySelector('#pilot-status');
const pilotStatusFacts = document.querySelector('#pilot-status-facts');
const pilotArmButton = document.querySelector('#pilot-arm-button');
const pilotStopButton = document.querySelector('#pilot-stop-button');
const pilotStopReason = document.querySelector('#pilot-stop-reason');
const telebirrDevicePairingForm = document.querySelector('#telebirr-device-pairing-form');
const telebirrDevicePairingConfirmation = document.querySelector('#telebirr-device-pairing-confirmation');
const telebirrDevicePairingButton = document.querySelector('#telebirr-device-pairing-button');
const telebirrDevicePairingStatus = document.querySelector('#telebirr-device-pairing-status');
const telebirrDevicePairingReceipt = document.querySelector('#telebirr-device-pairing-receipt');
const telebirrDevicePairingPackage = document.querySelector('#telebirr-device-pairing-package');
const telebirrDevicePairingCopyButton = document.querySelector('#telebirr-device-pairing-copy-button');
const telebirrDevicePairingClearButton = document.querySelector('#telebirr-device-pairing-clear-button');
const companionDevicePairingForm = document.querySelector('#companion-device-pairing-form');
const companionDevicePairingConfirmation = document.querySelector('#companion-device-pairing-confirmation');
const companionDevicePairingButton = document.querySelector('#companion-device-pairing-button');
const companionDevicePairingStatus = document.querySelector('#companion-device-pairing-status');
const companionDevicePairingReceipt = document.querySelector('#companion-device-pairing-receipt');
const companionDevicePairingPackage = document.querySelector('#companion-device-pairing-package');
const companionDevicePairingCopyButton = document.querySelector('#companion-device-pairing-copy-button');
const companionDevicePairingClearButton = document.querySelector('#companion-device-pairing-clear-button');
const companionConnectionStatus = document.querySelector('#companion-connection-status');
const companionConnectionDetail = document.querySelector('#companion-connection-detail');
const companionConnectionGuidance = document.querySelector('#companion-connection-guidance');
const companionConnectionRefresh = document.querySelector('#companion-connection-refresh');
const companionLookupForm = document.querySelector('#companion-lookup-form');
const companionLookupConfirmation = document.querySelector('#companion-lookup-confirmation');
const companionLookupButton = document.querySelector('#companion-lookup-button');
const companionLookupStatus = document.querySelector('#companion-lookup-status');
const companionLookupResult = document.querySelector('#companion-lookup-result');
const depositIntakeList = document.querySelector('#deposit-intake-list');
const receiverChangeReviewList = document.querySelector('#receiver-change-review-list');
const receiverChangeReviewRefresh = document.querySelector('#receiver-change-review-refresh');
const receiverChangeReviewOlder = document.querySelector('#receiver-change-review-older');

let accessToken;
let refreshToken;
let ownerAuthConfig;
let ownerSessionExpiresAt;
let ownerAbsoluteExpiresAt;
let accessTokenRefreshAt;
let ownerRefreshTimer;
let ownerRefreshPromise;
let ownerIdleTimer;
let ownerWarningTimer;
let ownerActivityTimer;
let ownerActivityPromise;
let ownerActivityPending = false;
let ownerLastActivityRequestAt = 0;
let ownerAuthGeneration = 0;
let receiverChangeReviewCursor;
let receiverChangeReviewRequest = 0;
let supportContactRevision;
let kemerbetSigninRevision;
let kemerbetSigninRequest = 0;
let kemerbetSigninBusy = false;
let supportContactSavedUsername;
let supportContactRequest = 0;
let supportContactLoading = false;
let supportContactSaving = false;
let supportContactDirty = false;
let withdrawalContactRevision;
let withdrawalContactSavedUsername;
let withdrawalContactRequest = 0;
let withdrawalContactLoading = false;
let withdrawalContactSaving = false;
let withdrawalContactDirty = false;
let platformPlayRevision;
let platformPlaySavedUrl;
let platformPlayRequest = 0;
let platformPlayLoading = false;
let platformPlaySaving = false;
let platformPlayDirty = false;
let platformPlayPlatformCode = 'kemerbet';
const platformPlayLabels = new Map([['kemerbet', 'KemerBet']]);
const platformPlayDrafts = new Map();
let eligibleCbeUpgradeReceiver;
let loadedReceiverHistory = [];
let loadedReceiverHistoryReady = false;
let pendingKemerbetReadinessCohortRequestId;
let pendingKemerbetAgentProfileRequest;
let currentPilot;
let currentPilotLoaded = false;
let pendingTelebirrDevicePairingRequestId;
let currentTelebirrDevicePairing;
let telebirrDevicePairingExpiryTimer;
let pendingCompanionDevicePairingRequestId;
let currentCompanionDevicePairing;
let companionDevicePairingExpiryTimer;
let pendingCompanionLookupRequestId;
let currentCompanionLookup;
let companionLookupStatusLoadState = 'unknown';
let companionLookupPollTimer;
let companionConnectionPollTimer;
let companionConnectionExpiryTimer;
let companionConnectionRequest = 0;
let companionConnectionLoading = false;
let eligiblePilotPlayers = [];
let eligibleReadinessCohortPlayerCount = 0;
let readinessCohortPrepared = false;
let activeKemerbetAgentProfileId;
let kemerbetAgentProfileLoadState = 'unknown';
let kemerbetAgentProfileLoadSerial = 0;
let activeKemerbetAgentProfileLoadId;
let kemerbetAgentProfileMutationSerial = 0;
let activeKemerbetAgentProfileMutationId;
let currentKemerbetSession;
let kemerbetLifecycleApplicationGeneration = 0;
let kemerbetSessionMutationSerial = 0;
let activeKemerbetSessionMutationId;
let kemerbetRecoveryLaneKnown = false;
let kemerbetSecurityRecoveryRequired = false;
let kemerbetRecheckSpentFailedTerminal = false;
let kemerbetSecurityRecoveryCohortRequired = false;
let kemerbetSecurityRecoveryInProgress = false;
let kemerbetSecurityRecoverySessionAllowed = false;
let kemerbetSessionPollTimer;
let kemerbetSessionPollFailures = 0;
let kemerbetSessionReconnectNeeded = false;
let displayedKemerbetSessionGeneration;
let displayedKemerbetFrameSequence = 0;
let kemerbetInputPending = false;
let kemerbetInputLane = Promise.resolve();
let kemerbetPendingText = '';
let kemerbetTextFlushTimer;
const selectedPilotPlayerIds = new Set();
const expectedSupabaseUrls = Object.freeze(${JSON.stringify(OWNER_DASHBOARD_SUPABASE_ORIGINS)});
const OWNER_IDLE_LIFETIME_MS = 12 * 60 * 60 * 1_000;
const OWNER_ABSOLUTE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1_000;
const OWNER_IDLE_WARNING_MS = 5 * 60 * 1_000;
const OWNER_ACTIVITY_THROTTLE_MS = 5 * 1_000;
const ACCESS_TOKEN_REFRESH_MARGIN_MS = 60 * 1_000;
const OWNER_SESSION_STORAGE_KEY = 'fetanagent.owner.session.v2';
const LEGACY_OWNER_SESSION_STORAGE_KEY = 'fetanagent.owner.session.v1';
const KEMERBET_READINESS_REQUEST_STORAGE_KEY =
  'fetanagent.owner.kemerbet-readiness-request.v1';
const KEMERBET_AGENT_PROFILE_REQUEST_STORAGE_KEY =
  'fetanagent.owner.kemerbet-agent-profile-request.v1';
const TELEBIRR_DEVICE_PAIRING_REQUEST_STORAGE_KEY =
  'fetanagent.owner.telebirr-device-pairing-request.v1';
const ROUTINE_PHONE_CHALLENGE_REQUEST_STORAGE_KEY =
  'fetanagent.owner.routine-phone-challenge-request.v1';
const COMPANION_DEVICE_PAIRING_REQUEST_STORAGE_KEY =
  'fetanagent.owner.companion-device-pairing-request.v1';
const COMPANION_LOOKUP_REQUEST_STORAGE_KEY =
  'fetanagent.owner.companion-exact-five-lookup-request.v1';
const OWNER_TOKEN_REQUEST_TIMEOUT_MS = 10 * 1_000;
// Caddy's Owner upstream first-header deadline is 30 seconds. Fail locally first so the UI can
// reconcile an uncertain mutation using the same idempotency key instead of waiting on a gateway
// timeout whose response shape is no longer authoritative.
const OWNER_API_REQUEST_TIMEOUT_MS = 25 * 1_000;
const OWNER_RECONCILIATION_REQUEST_TIMEOUT_MS = 4 * 1_000;
const OWNER_REFRESH_RETRY_DELAY_MS = 5 * 1_000;
const KEMERBET_TEXT_BATCH_DELAY_MS = 180;
const KEMERBET_TEXT_BATCH_MAX_CHARS = 64;
const COMPANION_PILOT_LOOKUP_MAX_AGE_MS = 15 * 60 * 1_000;

function ownerTransportTimeoutError() {
  return new Error('owner_transport_timeout');
}

function ownerTransportNetworkError() {
  return new Error('owner_transport_network');
}

function isOwnerTransportError(error) {
  return error instanceof Error &&
    (error.message === 'owner_transport_timeout' ||
      error.message === 'owner_transport_network');
}

function createRequestDeadline(timeoutMs) {
  const controller = new AbortController();
  let complete = false;
  let timer;
  let rejectDeadline;
  const deadline = new Promise((_resolve, reject) => {
    rejectDeadline = reject;
    timer = window.setTimeout(() => {
      if (complete) return;
      const error = ownerTransportTimeoutError();
      rejectDeadline(error);
      controller.abort();
    }, timeoutMs);
  });
  return {
    cancel() {
      controller.abort();
    },
    finish() {
      if (complete) return;
      complete = true;
      if (timer !== undefined) window.clearTimeout(timer);
    },
    async run(operation) {
      if (complete) throw ownerTransportTimeoutError();
      try {
        return await Promise.race([Promise.resolve().then(operation), deadline]);
      } catch (error) {
        if (controller.signal.aborted) throw ownerTransportTimeoutError();
        throw error;
      }
    },
    signal: controller.signal,
  };
}

const RESPONSE_BODY_READERS = new Set([
  'arrayBuffer',
  'blob',
  'formData',
  'json',
  'text',
]);

function deadlineBoundResponse(response, deadline) {
  return new Proxy(response, {
    get(target, property) {
      if (property === 'clone') {
        return () => deadlineBoundResponse(target.clone(), deadline);
      }
      if (RESPONSE_BODY_READERS.has(property)) {
        return async (...args) => {
          try {
            return await deadline.run(() => target[property](...args));
          } finally {
            deadline.finish();
          }
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function beginDeadlineFetch(input, init, timeoutMs) {
  const deadline = createRequestDeadline(timeoutMs);
  try {
    const response = await deadline.run(() => fetch(input, { ...init, signal: deadline.signal }));
    return { deadline, response };
  } catch (error) {
    deadline.finish();
    if (isOwnerTransportError(error)) throw error;
    throw ownerTransportNetworkError();
  }
}

async function deadlineFetch(input, init, timeoutMs) {
  const request = await beginDeadlineFetch(input, init, timeoutMs);
  if (request.response.status === 204) request.deadline.finish();
  return deadlineBoundResponse(request.response, request.deadline);
}

function ordinaryKemerbetMutationAllowed() {
  return kemerbetRecoveryLaneKnown && !kemerbetSecurityRecoveryRequired;
}

function companionLookupPilotReady() {
  const completedAt = Date.parse(currentCompanionLookup?.completedAt || '');
  const now = Date.now();
  return currentCompanionLookup?.state === 'completed' &&
    currentCompanionLookup.foundCount === 5 &&
    currentCompanionLookup.notFoundCount === 0 &&
    currentCompanionLookup.reviewRequiredCount === 0 &&
    Number.isFinite(completedAt) && completedAt <= now + 30_000 &&
    completedAt >= now - COMPANION_PILOT_LOOKUP_MAX_AGE_MS;
}

function pilotDryRunMutationAllowed() {
  return kemerbetRecoveryLaneKnown && companionLookupPilotReady();
}

function readinessKemerbetMutationAllowed() {
  return kemerbetRecoveryLaneKnown &&
    (ordinaryKemerbetMutationAllowed() || kemerbetSecurityRecoveryCohortRequired);
}

function privateKemerbetSessionMutationAllowed() {
  return kemerbetRecoveryLaneKnown && (ordinaryKemerbetMutationAllowed() || (
    kemerbetSecurityRecoveryRequired &&
    kemerbetSecurityRecoveryInProgress &&
    kemerbetSecurityRecoverySessionAllowed &&
    !kemerbetRecheckSpentFailedTerminal &&
    !kemerbetSecurityRecoveryCohortRequired
  ));
}

function invalidateKemerbetLifecycleApplications() {
  kemerbetLifecycleApplicationGeneration += 1;
  if (kemerbetSessionPollTimer !== undefined) window.clearTimeout(kemerbetSessionPollTimer);
  kemerbetSessionPollTimer = undefined;
}

function beginKemerbetLifecycleObservation() {
  invalidateKemerbetLifecycleApplications();
  return Object.freeze({
    applicationGeneration: kemerbetLifecycleApplicationGeneration,
    authGeneration: ownerAuthGeneration,
    platformAgentAccountId: activeKemerbetAgentProfileId,
  });
}

function currentKemerbetLifecycleObservation(observation) {
  return observation.applicationGeneration === kemerbetLifecycleApplicationGeneration &&
    observation.authGeneration === ownerAuthGeneration &&
    observation.platformAgentAccountId === activeKemerbetAgentProfileId &&
    Boolean(accessToken);
}

function beginKemerbetAgentProfileLoad() {
  if (activeKemerbetAgentProfileLoadId !== undefined) return undefined;
  kemerbetAgentProfileLoadSerial += 1;
  activeKemerbetAgentProfileLoadId = kemerbetAgentProfileLoadSerial;
  return Object.freeze({
    authGeneration: ownerAuthGeneration,
    loadId: activeKemerbetAgentProfileLoadId,
  });
}

function currentKemerbetAgentProfileLoad(load) {
  return load.loadId === activeKemerbetAgentProfileLoadId &&
    load.authGeneration === ownerAuthGeneration &&
    Boolean(accessToken);
}

function invalidateKemerbetAgentProfileLoads() {
  kemerbetAgentProfileLoadSerial += 1;
  activeKemerbetAgentProfileLoadId = undefined;
}

function finishKemerbetAgentProfileLoad(load) {
  if (load.loadId !== activeKemerbetAgentProfileLoadId) return false;
  const current = currentKemerbetAgentProfileLoad(load);
  activeKemerbetAgentProfileLoadId = undefined;
  return current;
}

function beginKemerbetAgentProfileMutation() {
  if (activeKemerbetAgentProfileMutationId !== undefined ||
      activeKemerbetAgentProfileLoadId !== undefined ||
      activeKemerbetSessionMutationId !== undefined || kemerbetInputPending ||
      kemerbetReadinessCohortForm.dataset.ownerBusy === 'true' ||
      kemerbetAgentProfileLoadState !== 'loaded' || !kemerbetRecoveryLaneKnown) return undefined;
  kemerbetAgentProfileMutationSerial += 1;
  activeKemerbetAgentProfileMutationId = kemerbetAgentProfileMutationSerial;
  invalidateKemerbetLifecycleApplications();
  kemerbetRecoveryLaneKnown = false;
  kemerbetAgentRefreshButton.disabled = true;
  return Object.freeze({
    authGeneration: ownerAuthGeneration,
    mutationId: activeKemerbetAgentProfileMutationId,
  });
}

function currentKemerbetAgentProfileMutation(mutation) {
  return mutation.mutationId === activeKemerbetAgentProfileMutationId &&
    mutation.authGeneration === ownerAuthGeneration && Boolean(accessToken);
}

function invalidateKemerbetAgentProfileMutations() {
  kemerbetAgentProfileMutationSerial += 1;
  activeKemerbetAgentProfileMutationId = undefined;
}

function finishKemerbetAgentProfileMutation(mutation) {
  if (mutation.mutationId !== activeKemerbetAgentProfileMutationId) return false;
  const current = currentKemerbetAgentProfileMutation(mutation);
  activeKemerbetAgentProfileMutationId = undefined;
  if (!current) return false;
  kemerbetAgentRefreshButton.disabled = false;
  if (accessToken && activeKemerbetAgentProfileId) kemerbetSessionReconnectNeeded = true;
  return true;
}

function beginKemerbetSessionMutation() {
  if (activeKemerbetSessionMutationId !== undefined ||
      activeKemerbetAgentProfileMutationId !== undefined ||
      activeKemerbetAgentProfileLoadId !== undefined || kemerbetInputPending ||
      kemerbetAgentProfileLoadState !== 'loaded' || !kemerbetRecoveryLaneKnown) return undefined;
  kemerbetSessionMutationSerial += 1;
  activeKemerbetSessionMutationId = kemerbetSessionMutationSerial;
  kemerbetAgentRefreshButton.disabled = true;
  return Object.freeze({
    lifecycleObservation: beginKemerbetLifecycleObservation(),
    mutationId: activeKemerbetSessionMutationId,
  });
}

function finishKemerbetSessionMutation(mutationId) {
  if (activeKemerbetSessionMutationId !== mutationId) return false;
  activeKemerbetSessionMutationId = undefined;
  kemerbetAgentRefreshButton.disabled = false;
  if (accessToken && activeKemerbetAgentProfileId && !kemerbetRecoveryLaneKnown) {
    kemerbetSessionReconnectNeeded = true;
  }
  return true;
}

function applyKemerbetQuarantineMutationBoundary() {
  const profileControlsReady = Boolean(accessToken) &&
    kemerbetAgentProfileLoadState === 'loaded' &&
    kemerbetRecoveryLaneKnown && activeKemerbetAgentProfileMutationId === undefined;
  const pendingProfileRequest = resolvePendingKemerbetAgentProfileRequestForRecoveryLane(true);
  if (!kemerbetRecoveryLaneKnown) {
    for (const form of [
      receiverForm,
      cbeUpgradeForm,
      kemerbetReadinessCohortForm,
      kemerbetAgentProfileForm,
      pilotPrepareForm,
    ]) {
      if (!form) continue;
      for (const element of form.elements) element.disabled = true;
    }
    for (const element of document.querySelectorAll('[data-kemerbet-state-mutation]')) {
      element.disabled = true;
    }
    kemerbetSessionConfirmation.disabled = true;
    kemerbetSessionStartButton.disabled = true;
    kemerbetSessionStopButton.disabled = true;
    pilotArmButton.disabled = true;
    updateKemerbetReadinessCohortAvailability();
    updatePilotPreparationAvailability();
    updateKemerbetAgentProfileStatus();
    return;
  }
  if (!kemerbetSecurityRecoveryRequired) {
    for (const form of [
      receiverForm,
      cbeUpgradeForm,
      kemerbetReadinessCohortForm,
      kemerbetAgentProfileForm,
      pilotPrepareForm,
    ]) {
      if (!form) continue;
      if (form.dataset.ownerBusy === 'true') continue;
      for (const element of form.elements) {
        element.disabled = form === kemerbetAgentProfileForm && !profileControlsReady;
      }
    }
    if (pendingProfileRequest) {
      kemerbetAgentProfileReason.value = pendingProfileRequest.configurationReason;
      kemerbetAgentProfileReason.disabled = true;
    }
    updateKemerbetReadinessCohortAvailability();
    updatePilotPreparationAvailability();
    updateKemerbetAgentProfileStatus();
    updateCbeUpgradeAvailability();
    return;
  }
  for (const form of [receiverForm, cbeUpgradeForm]) {
    if (!form) continue;
    for (const element of form.elements) element.disabled = true;
  }
  for (const element of pilotPrepareForm.elements) {
    element.disabled = !companionLookupPilotReady() || pilotPrepareForm.dataset.ownerBusy === 'true';
  }
  if (kemerbetSecurityRecoveryCohortRequired) {
    if (kemerbetReadinessCohortForm.dataset.ownerBusy !== 'true') {
      for (const element of kemerbetReadinessCohortForm.elements) element.disabled = false;
    }
  } else {
    for (const element of kemerbetReadinessCohortForm.elements) element.disabled = true;
  }
  if (!profileControlsReady || kemerbetAgentProfileForm.dataset.ownerBusy === 'true' ||
    kemerbetRecheckSpentFailedTerminal ||
    kemerbetSecurityRecoveryCohortRequired ||
    kemerbetSecurityRecoveryInProgress
  ) {
    for (const element of kemerbetAgentProfileForm.elements) element.disabled = true;
  } else {
    for (const element of kemerbetAgentProfileForm.elements) element.disabled = false;
  }
  for (const element of document.querySelectorAll('[data-kemerbet-state-mutation="ordinary"]')) {
    element.disabled = true;
  }
  for (const element of document.querySelectorAll('[data-kemerbet-state-mutation="pilot_dry_run"]')) {
    element.disabled = !companionLookupPilotReady() || Boolean(currentPilot);
  }
  if (privateKemerbetSessionMutationAllowed()) {
    kemerbetSessionConfirmation.disabled = Boolean(currentKemerbetSession?.active);
    kemerbetSessionStartButton.disabled = !activeKemerbetAgentProfileId ||
      currentKemerbetSession?.phase !== 'idle';
    kemerbetSessionStopButton.disabled = !currentKemerbetSession?.active ||
      currentKemerbetSession.phase === 'stopping';
  } else {
    kemerbetSessionConfirmation.checked = false;
    kemerbetSessionConfirmation.disabled = true;
    kemerbetSessionStartButton.disabled = true;
    kemerbetSessionStopButton.disabled = true;
  }
  pilotArmButton.disabled = !companionLookupPilotReady() || !currentPilot ||
    currentPilot.pilotStatus !== 'draft' || currentPilot.financiallyActive ||
    Date.parse(currentPilot.expiresAt) <= Date.now();
  pilotStopButton.disabled = !currentPilot || currentPilot.pilotStatus === 'stopped';
  if (
    !kemerbetRecheckSpentFailedTerminal &&
    !kemerbetSecurityRecoveryCohortRequired &&
    !kemerbetSecurityRecoveryInProgress
  ) {
    kemerbetAgentProfileReason.value = 'security_recovery';
  }
  if (pendingProfileRequest) {
    kemerbetAgentProfileReason.value = pendingProfileRequest.configurationReason;
  }
  kemerbetAgentProfileReason.disabled = true;
  updateKemerbetReadinessCohortAvailability();
  updatePilotPreparationAvailability();
  updateKemerbetAgentProfileStatus();
}

function requireOrdinaryKemerbetMutation() {
  if (ordinaryKemerbetMutationAllowed()) return true;
  applyKemerbetQuarantineMutationBoundary();
  setNotice(
    kemerbetRecheckSpentFailedTerminal
      ? 'The one-use KemerBet recheck authorization is spent and failed terminally. It cannot be retried; every mutation remains disabled and no money moves.'
      : kemerbetSecurityRecoverySessionAllowed
        ? 'KemerBet security recovery is in progress. Only the exact recovery private sign-in and read-only status refreshes are available; no money moves.'
        : 'KemerBet security recovery is required. Only the exact security-recovery profile action and read-only status refreshes are available; no money moves.',
  );
  return false;
}

function requirePilotDryRunMutation() {
  if (pilotDryRunMutationAllowed()) return true;
  applyKemerbetQuarantineMutationBoundary();
  setNotice(
    'Complete one fresh signed five-for-five companion lookup before preparing or arming the TeleBirr dry-run pilot. No money moves.',
  );
  return false;
}

function requirePrivateKemerbetSessionMutation() {
  if (privateKemerbetSessionMutationAllowed()) return true;
  applyKemerbetQuarantineMutationBoundary();
  const message = kemerbetRecheckSpentFailedTerminal
      ? 'The one-use KemerBet recheck authorization is terminally spent. Private sign-in cannot be reopened.'
      : 'Private KemerBet sign-in is unavailable in this recovery state. Amount, Transfer, final action, and money movement remain disabled.';
  kemerbetSessionStatus.textContent = message;
  setNotice(message);
  return false;
}

function requireKemerbetReadinessCohortMutation() {
  if (readinessKemerbetMutationAllowed()) return true;
  applyKemerbetQuarantineMutationBoundary();
  setNotice(
    kemerbetRecheckSpentFailedTerminal
      ? 'The one-use KemerBet recheck authorization is terminally spent and cannot be retried.'
      : 'KemerBet security recovery is already in progress. Another readiness cohort cannot be prepared.',
  );
  return false;
}

function setNotice(message) {
  notice.textContent = message;
}

function setBusy(form, busy) {
  form.dataset.ownerBusy = busy ? 'true' : 'false';
  for (const element of form.elements) element.disabled = busy;
}

function normalizedSupportUsername(value) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const username = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
  return /^[A-Za-z0-9_]{5,32}$/.test(username) ? username.toLowerCase() : undefined;
}

function setSupportContactFeedback(message) {
  supportContactFeedback.textContent = message;
  supportContactFeedback.hidden = !message;
}

function updateSupportContactControls() {
  setBusy(supportContactForm, supportContactSaving);
  supportContactRefresh.disabled = !accessToken || supportContactLoading || supportContactSaving;
  supportContactSave.disabled = !accessToken || supportContactLoading || supportContactSaving ||
    supportContactRevision === undefined || !supportContactConfirmation.checked ||
    normalizedSupportUsername(supportContactUsername.value) === undefined;
}

function renderSupportContactPreview() {
  const username = normalizedSupportUsername(supportContactUsername.value);
  supportContactLink.hidden = !username;
  supportContactLink.removeAttribute('href');
  supportContactLink.textContent = '';
  supportContactPreview.textContent = username === undefined
    ? 'Invalid username: use 5–32 ASCII letters, digits, or underscores, with an optional @.'
    : username === null ? 'No public contact will be published.' : 'Public link preview:';
  if (username) {
    const link = 'https://t.me/' + username;
    supportContactLink.href = link;
    supportContactLink.textContent = link;
  }
  updateSupportContactControls();
}

function clearSupportContact() {
  supportContactRequest += 1;
  supportContactRevision = undefined;
  supportContactSavedUsername = undefined;
  supportContactLoading = false;
  supportContactSaving = false;
  supportContactDirty = false;
  supportContactUsername.value = '';
  supportContactConfirmation.checked = false;
  supportContactSaved.textContent = 'Sign in to load the saved contact.';
  setSupportContactFeedback('');
  renderSupportContactPreview();
}

function validSupportContact(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).join(',') !== 'supportContact') return false;
  const value = payload.supportContact;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'revision,telegramUsername,updatedAt' ||
      !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (value.telegramUsername !== null && (typeof value.telegramUsername !== 'string' ||
        !/^[a-z0-9_]{5,32}$/.test(value.telegramUsername)))) return false;
  if (value.revision === 0) return value.telegramUsername === null && value.updatedAt === null;
  return typeof value.updatedAt === 'string' &&
    Number.isFinite(Date.parse(value.updatedAt)) &&
    new Date(value.updatedAt).toISOString() === value.updatedAt;
}

function renderSavedSupportContact(value) {
  supportContactRevision = value.revision;
  supportContactSavedUsername = value.telegramUsername;
  supportContactSaved.textContent = 'Last confirmed saved contact: ' +
    (value.telegramUsername === null ? 'not configured (disabled)' : '@' + value.telegramUsername) +
    '. Revision ' + value.revision +
    (value.updatedAt === null ? '.' : '. Updated ' + new Date(value.updatedAt).toLocaleString() + '.');
}

async function supportContactRequestForSession(generation, init) {
  await ensureFreshOwnerAccessToken();
  if (generation !== ownerAuthGeneration || !accessToken) throw new Error('signed_out');
  const request = await beginDeadlineFetch('/v1/owner/support-contact', {
    ...init,
    cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + accessToken },
  }, OWNER_API_REQUEST_TIMEOUT_MS);
  if (generation !== ownerAuthGeneration || !accessToken) {
    request.deadline.cancel();
    request.deadline.finish();
    throw new Error('signed_out');
  }
  if (request.response.status !== 200) {
    request.deadline.cancel();
    request.deadline.finish();
    if (request.response.status === 401 || request.response.status === 403) {
      signOut('Your session is unavailable or is not an active Owner.');
      throw new Error('signed_out');
    }
    return { status: request.response.status };
  }
  const payload = await deadlineBoundResponse(request.response, request.deadline).json();
  return { status: 200, payload };
}

function clearKemerbetSignin() {
  kemerbetSigninRequest += 1;
  kemerbetSigninRevision = undefined;
  kemerbetSigninBusy = false;
  kemerbetSigninUsername.value = '';
  kemerbetSigninPassword.value = '';
  kemerbetSigninStatus.textContent = 'Sign in to load these settings.';
  kemerbetSigninSave.disabled = true;
}

async function loadKemerbetSignin() {
  if (!accessToken || kemerbetSigninBusy) return;
  const generation = ownerAuthGeneration;
  const request = ++kemerbetSigninRequest;
  kemerbetSigninStatus.textContent = 'Loading sign-in settings…';
  kemerbetSigninSave.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-signin', { method: 'GET', headers: {} });
    if (generation !== ownerAuthGeneration || request !== kemerbetSigninRequest) return;
    if (response.status !== 200) throw new Error('unavailable');
    const payload = await response.json();
    const value = payload?.settings;
    if (value !== null && (!value || typeof value !== 'object' ||
        typeof value.username !== 'string' || !Number.isSafeInteger(value.revision) || value.revision < 1 ||
        typeof value.platformAgentAccountId !== 'string')) throw new Error('invalid_response');
    if (value && value.platformAgentAccountId !== activeKemerbetAgentProfileId) throw new Error('account_changed');
    kemerbetSigninRevision = value?.revision ?? 0;
    kemerbetSigninUsername.value = value?.username ?? '';
    kemerbetSigninPassword.value = '';
    kemerbetSigninStatus.textContent = value
      ? 'Automatic sign-in is configured. Enter the password again to change it.'
      : 'Automatic sign-in is not configured yet.';
    kemerbetSigninSave.disabled = !activeKemerbetAgentProfileId;
  } catch (error) {
    if (generation === ownerAuthGeneration && request === kemerbetSigninRequest && !isSignedOutError(error)) {
      kemerbetSigninRevision = undefined;
      kemerbetSigninStatus.textContent = 'Sign-in settings are unavailable. Open System again to retry.';
    }
  }
}

async function saveKemerbetSignin() {
  if (!accessToken || kemerbetSigninBusy || kemerbetSigninRevision === undefined ||
      !activeKemerbetAgentProfileId) return;
  const username = kemerbetSigninUsername.value;
  const password = kemerbetSigninPassword.value;
  if (!username || username !== username.trim() || username.length > 128 ||
      !password || password.length > 256 || /[\\u0000-\\u001f\\u007f]/.test(username + password)) {
    kemerbetSigninStatus.textContent = 'Enter a valid username and password.';
    return;
  }
  const generation = ownerAuthGeneration;
  const request = ++kemerbetSigninRequest;
  kemerbetSigninBusy = true;
  kemerbetSigninSave.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-signin', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        platformAgentAccountId: activeKemerbetAgentProfileId,
        username, password, expectedRevision: kemerbetSigninRevision,
      }),
    });
    if (generation !== ownerAuthGeneration || request !== kemerbetSigninRequest) return;
    if (response.status === 409) {
      kemerbetSigninStatus.textContent = 'Settings changed elsewhere. Open System again to refresh.';
      kemerbetSigninRevision = undefined;
      return;
    }
    if (response.status !== 200) throw new Error('unavailable');
    const payload = await response.json();
    if (!payload?.settings || payload.settings.platformAgentAccountId !== activeKemerbetAgentProfileId ||
        payload.settings.username !== username || !Number.isSafeInteger(payload.settings.revision))
      throw new Error('invalid_response');
    kemerbetSigninRevision = payload.settings.revision;
    kemerbetSigninStatus.textContent = 'Saved. The Companion will use these credentials the next time KemerBet asks it to sign in.';
  } catch (error) {
    if (generation === ownerAuthGeneration && request === kemerbetSigninRequest && !isSignedOutError(error))
      kemerbetSigninStatus.textContent = 'Could not confirm the save. Open System again to refresh before retrying.';
  } finally {
    kemerbetSigninPassword.value = '';
    kemerbetSigninBusy = false;
    kemerbetSigninSave.disabled = kemerbetSigninRevision === undefined || !activeKemerbetAgentProfileId;
  }
}

async function loadSupportContact() {
  if (!accessToken || supportContactLoading || supportContactSaving) return;
  const generation = ownerAuthGeneration;
  const requestId = ++supportContactRequest;
  const current = () => generation === ownerAuthGeneration &&
    requestId === supportContactRequest && !!accessToken;
  supportContactLoading = true;
  supportContactRevision = undefined;
  supportContactConfirmation.checked = false;
  setSupportContactFeedback('Loading saved support contact…');
  updateSupportContactControls();
  try {
    const result = await supportContactRequestForSession(generation, { method: 'GET' });
    if (!current()) return;
    if (result.status !== 200 || !validSupportContact(result.payload)) throw new Error('unavailable');
    renderSavedSupportContact(result.payload.supportContact);
    if (!supportContactDirty) {
      supportContactUsername.value = result.payload.supportContact.telegramUsername ?? '';
      supportContactConfirmation.checked = false;
    }
    setSupportContactFeedback(supportContactDirty
      ? 'Saved contact refreshed. Your unsaved draft has been kept; review it before saving.'
      : 'Saved support contact loaded.');
  } catch (error) {
    if (current() && !isSignedOutError(error)) {
      setSupportContactFeedback('Support contact is temporarily unavailable. Refresh saved contact before saving.');
    }
  } finally {
    if (current()) {
      supportContactLoading = false;
      renderSupportContactPreview();
    }
  }
}

async function saveSupportContact() {
  if (!accessToken || supportContactLoading || supportContactSaving) return;
  const username = normalizedSupportUsername(supportContactUsername.value);
  if (username === undefined) {
    setSupportContactFeedback('Invalid username. Enter 5–32 ASCII letters, digits, or underscores, not a URL.');
    return;
  }
  if (!supportContactConfirmation.checked) {
    setSupportContactFeedback('Check the preview and confirm that you approve publishing or disabling this contact.');
    return;
  }
  if (supportContactRevision === undefined) {
    setSupportContactFeedback('Refresh saved contact before saving.');
    return;
  }
  const generation = ownerAuthGeneration;
  const requestId = ++supportContactRequest;
  const expectedRevision = supportContactRevision;
  const previousUsername = supportContactSavedUsername;
  const current = () => generation === ownerAuthGeneration &&
    requestId === supportContactRequest && !!accessToken;
  supportContactSaving = true;
  setSupportContactFeedback('Saving support contact…');
  updateSupportContactControls();
  try {
    const result = await supportContactRequestForSession(generation, {
      method: 'POST', body: JSON.stringify({ telegramUsername: username, expectedRevision }),
    });
    if (!current()) return;
    if (result.status === 400) {
      setSupportContactFeedback('The username was not accepted. Check the username and your confirmation, then try again.');
      return;
    }
    if (result.status === 409) {
      supportContactRevision = undefined;
      supportContactConfirmation.checked = false;
      setSupportContactFeedback('The saved contact changed elsewhere. Refresh saved contact, review your draft, and save again.');
      return;
    }
    if (result.status !== 200 || !validSupportContact(result.payload) ||
        result.payload.supportContact.telegramUsername !== username ||
        result.payload.supportContact.revision < expectedRevision ||
        (result.payload.supportContact.revision === expectedRevision && username !== previousUsername)) {
      throw new Error('unconfirmed');
    }
    renderSavedSupportContact(result.payload.supportContact);
    supportContactDirty = false;
    supportContactUsername.value = username ?? '';
    supportContactConfirmation.checked = false;
    setSupportContactFeedback(username === null
      ? 'Saved. The public support contact is disabled.'
      : 'Saved. The public support link is https://t.me/' + username + '.');
  } catch (error) {
    if (current() && !isSignedOutError(error)) {
      supportContactRevision = undefined;
      supportContactConfirmation.checked = false;
      setSupportContactFeedback('Saving could not be confirmed. Refresh saved contact before retrying; your draft has been kept.');
    }
  } finally {
    if (current()) {
      supportContactSaving = false;
      renderSupportContactPreview();
    }
  }
}

function setWithdrawalContactFeedback(message) {
  withdrawalContactFeedback.textContent = message;
  withdrawalContactFeedback.hidden = !message;
}

function updateWithdrawalContactControls() {
  setBusy(withdrawalContactForm, withdrawalContactSaving);
  withdrawalContactRefresh.disabled = !accessToken || withdrawalContactLoading || withdrawalContactSaving;
  withdrawalContactSave.disabled = !accessToken || withdrawalContactLoading || withdrawalContactSaving ||
    withdrawalContactRevision === undefined || !withdrawalContactConfirmation.checked ||
    normalizedSupportUsername(withdrawalContactUsername.value) === undefined;
}

function renderWithdrawalContactPreview() {
  const username = normalizedSupportUsername(withdrawalContactUsername.value);
  withdrawalContactLink.hidden = !username;
  withdrawalContactLink.removeAttribute('href');
  withdrawalContactLink.textContent = '';
  withdrawalContactPreview.textContent = username === undefined
    ? 'Invalid username: use 5–32 ASCII letters, digits, or underscores, with an optional @.'
    : username === null ? 'The withdrawal link will be disabled.' : 'Telegram chat preview:';
  if (username) {
    const link = 'https://t.me/' + username;
    withdrawalContactLink.href = link;
    withdrawalContactLink.textContent = link;
  }
  updateWithdrawalContactControls();
}

function clearWithdrawalContact() {
  withdrawalContactRequest += 1;
  withdrawalContactRevision = undefined;
  withdrawalContactSavedUsername = undefined;
  withdrawalContactLoading = false;
  withdrawalContactSaving = false;
  withdrawalContactDirty = false;
  withdrawalContactUsername.value = '';
  withdrawalContactConfirmation.checked = false;
  withdrawalContactSaved.textContent = 'Sign in to load the saved contact.';
  setWithdrawalContactFeedback('');
  renderWithdrawalContactPreview();
}

function validWithdrawalContact(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).join(',') !== 'withdrawalContact') return false;
  const value = payload.withdrawalContact;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'revision,telegramUsername,updatedAt' ||
      !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (value.telegramUsername !== null && (typeof value.telegramUsername !== 'string' ||
        !/^[a-z0-9_]{5,32}$/.test(value.telegramUsername)))) return false;
  if (value.revision === 0) return value.updatedAt === null;
  return typeof value.updatedAt === 'string' &&
    Number.isFinite(Date.parse(value.updatedAt)) &&
    new Date(value.updatedAt).toISOString() === value.updatedAt;
}

function renderSavedWithdrawalContact(value) {
  withdrawalContactRevision = value.revision;
  withdrawalContactSavedUsername = value.telegramUsername;
  withdrawalContactSaved.textContent = 'Last confirmed saved contact: ' +
    (value.telegramUsername === null ? 'not configured (disabled)' : '@' + value.telegramUsername) +
    '. Revision ' + value.revision +
    (value.updatedAt === null ? ' (launch setting).' : '. Updated ' + new Date(value.updatedAt).toLocaleString() + '.');
}

async function withdrawalContactRequestForSession(generation, init) {
  await ensureFreshOwnerAccessToken();
  if (generation !== ownerAuthGeneration || !accessToken) throw new Error('signed_out');
  const request = await beginDeadlineFetch('/v1/owner/withdrawal-contact', {
    ...init,
    cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + accessToken },
  }, OWNER_API_REQUEST_TIMEOUT_MS);
  if (generation !== ownerAuthGeneration || !accessToken) {
    request.deadline.cancel();
    request.deadline.finish();
    throw new Error('signed_out');
  }
  if (request.response.status !== 200) {
    request.deadline.cancel();
    request.deadline.finish();
    if (request.response.status === 401 || request.response.status === 403) {
      signOut('Your session is unavailable or is not an active Owner.');
      throw new Error('signed_out');
    }
    return { status: request.response.status };
  }
  const payload = await deadlineBoundResponse(request.response, request.deadline).json();
  return { status: 200, payload };
}

async function loadWithdrawalContact() {
  if (!accessToken || withdrawalContactLoading || withdrawalContactSaving) return;
  const generation = ownerAuthGeneration;
  const requestId = ++withdrawalContactRequest;
  const current = () => generation === ownerAuthGeneration &&
    requestId === withdrawalContactRequest && !!accessToken;
  withdrawalContactLoading = true;
  withdrawalContactRevision = undefined;
  withdrawalContactConfirmation.checked = false;
  setWithdrawalContactFeedback('Loading saved withdrawal contact…');
  updateWithdrawalContactControls();
  try {
    const result = await withdrawalContactRequestForSession(generation, { method: 'GET' });
    if (!current()) return;
    if (result.status !== 200 || !validWithdrawalContact(result.payload)) throw new Error('unavailable');
    renderSavedWithdrawalContact(result.payload.withdrawalContact);
    if (!withdrawalContactDirty) {
      withdrawalContactUsername.value = result.payload.withdrawalContact.telegramUsername ?? '';
      withdrawalContactConfirmation.checked = false;
    }
    setWithdrawalContactFeedback(withdrawalContactDirty
      ? 'Saved contact refreshed. Your unsaved draft has been kept; review it before saving.'
      : 'Saved withdrawal contact loaded.');
  } catch (error) {
    if (current() && !isSignedOutError(error)) {
      setWithdrawalContactFeedback('Withdrawal contact is temporarily unavailable. Refresh saved contact before saving.');
    }
  } finally {
    if (current()) {
      withdrawalContactLoading = false;
      renderWithdrawalContactPreview();
    }
  }
}

async function saveWithdrawalContact() {
  if (!accessToken || withdrawalContactLoading || withdrawalContactSaving) return;
  const username = normalizedSupportUsername(withdrawalContactUsername.value);
  if (username === undefined) {
    setWithdrawalContactFeedback('Invalid username. Enter 5–32 ASCII letters, digits, or underscores, not a URL.');
    return;
  }
  if (!withdrawalContactConfirmation.checked) {
    setWithdrawalContactFeedback('Check the preview and confirm that you approve publishing or disabling this contact.');
    return;
  }
  if (withdrawalContactRevision === undefined) {
    setWithdrawalContactFeedback('Refresh saved contact before saving.');
    return;
  }
  const generation = ownerAuthGeneration;
  const requestId = ++withdrawalContactRequest;
  const expectedRevision = withdrawalContactRevision;
  const previousUsername = withdrawalContactSavedUsername;
  const current = () => generation === ownerAuthGeneration &&
    requestId === withdrawalContactRequest && !!accessToken;
  withdrawalContactSaving = true;
  setWithdrawalContactFeedback('Saving withdrawal contact…');
  updateWithdrawalContactControls();
  try {
    const result = await withdrawalContactRequestForSession(generation, {
      method: 'POST', body: JSON.stringify({ telegramUsername: username, expectedRevision }),
    });
    if (!current()) return;
    if (result.status === 400) {
      setWithdrawalContactFeedback('The username was not accepted. Check the username and your confirmation, then try again.');
      return;
    }
    if (result.status === 409) {
      withdrawalContactRevision = undefined;
      withdrawalContactConfirmation.checked = false;
      setWithdrawalContactFeedback('The saved contact changed elsewhere. Refresh saved contact, review your draft, and save again.');
      return;
    }
    if (result.status !== 200 || !validWithdrawalContact(result.payload) ||
        result.payload.withdrawalContact.telegramUsername !== username ||
        result.payload.withdrawalContact.revision < expectedRevision ||
        (result.payload.withdrawalContact.revision === expectedRevision && username !== previousUsername)) {
      throw new Error('unconfirmed');
    }
    renderSavedWithdrawalContact(result.payload.withdrawalContact);
    withdrawalContactDirty = false;
    withdrawalContactUsername.value = username ?? '';
    withdrawalContactConfirmation.checked = false;
    setWithdrawalContactFeedback(username === null
      ? 'Saved. The manual withdrawal link is disabled.'
      : 'Saved. Withdraw now opens the Telegram chat for @' + username + '.');
  } catch (error) {
    if (current() && !isSignedOutError(error)) {
      withdrawalContactRevision = undefined;
      withdrawalContactConfirmation.checked = false;
      setWithdrawalContactFeedback('Saving could not be confirmed. Refresh saved contact before retrying; your draft has been kept.');
    }
  } finally {
    if (current()) {
      withdrawalContactSaving = false;
      renderWithdrawalContactPreview();
    }
  }
}

function normalizedPlatformPlayUrl(value) {
  if (value === '') return null;
  if (typeof value !== 'string' || value !== value.trim() ||
      [...value].some((character) => character <= ' ' ||
        character === String.fromCharCode(92) || character === String.fromCharCode(127))) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname.includes('.') || url.username ||
        url.password || url.hash || url.port || url.href.length > 2048 ||
        url.hostname === 'fetanagent.com' || url.hostname.endsWith('.fetanagent.com'))
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function setPlatformPlayFeedback(message) {
  platformPlayFeedback.textContent = message;
  platformPlayFeedback.hidden = !message;
}

function platformPlayLabel() {
  return platformPlayLabels.get(platformPlayPlatformCode) || platformPlayPlatformCode;
}

function rememberPlatformPlayDraft() {
  platformPlayDrafts.set(platformPlayPlatformCode, {
    revision: platformPlayRevision,
    savedUrl: platformPlaySavedUrl,
    savedText: platformPlaySaved.textContent,
    draftUrl: platformPlayUrl.value,
    dirty: platformPlayDirty,
  });
}

async function selectPlatformPlay(code) {
  if (platformPlaySaving || !platformPlayLabels.has(code)) {
    platformPlayPlatform.value = platformPlayPlatformCode;
    return;
  }
  if (code === platformPlayPlatformCode) return;
  rememberPlatformPlayDraft();
  platformPlayPlatformCode = code;
  platformPlayPlatform.value = code;
  platformPlayRequest += 1;
  platformPlayLoading = false;
  const draft = platformPlayDrafts.get(code);
  platformPlayRevision = draft?.revision;
  platformPlaySavedUrl = draft?.savedUrl;
  platformPlayDirty = draft?.dirty || false;
  platformPlayUrl.value = draft?.draftUrl || '';
  platformPlaySaved.textContent = draft?.savedText || 'Refresh to load the saved link.';
  platformPlayConfirmation.checked = false;
  setPlatformPlayFeedback('');
  renderPlatformPlayPreview();
  await loadPlatformPlay();
}

async function renderPlatformPlayPlatforms(catalog) {
  const platforms = validPlatformPlayCatalog(catalog);
  if (!platforms) return;
  const labels = new Map(platforms.map((platform) => [platform.code, platform.displayName]));
  const previousCode = platformPlayPlatformCode;
  platformPlayLabels.clear();
  for (const [code, label] of labels) platformPlayLabels.set(code, label);
  platformPlayPlatform.replaceChildren(...platforms.map((platform) => {
    const option = document.createElement('option');
    option.value = platform.code;
    option.textContent = platform.displayName;
    return option;
  }));
  platformPlayPlatform.value = labels.has(previousCode) ? previousCode : 'kemerbet';
  if (platformPlayPlatform.value !== previousCode)
    await selectPlatformPlay(platformPlayPlatform.value);
}

async function loadPlatformPlayPlatforms() {
  const generation = ownerAuthGeneration;
  const catalog = await loadPlatformPlayCatalog();
  if (generation === ownerAuthGeneration && accessToken && catalog)
    await renderPlatformPlayPlatforms(catalog);
}

function updatePlatformPlayControls() {
  setBusy(platformPlayForm, platformPlaySaving);
  platformPlayPlatform.disabled = !accessToken || platformPlaySaving;
  platformPlayRefresh.disabled = !accessToken || platformPlayLoading || platformPlaySaving;
  platformPlaySave.disabled = !accessToken || platformPlayLoading || platformPlaySaving ||
    platformPlayRevision === undefined || !platformPlayConfirmation.checked ||
    normalizedPlatformPlayUrl(platformPlayUrl.value) === undefined;
}

function renderPlatformPlayPreview() {
  const destination = normalizedPlatformPlayUrl(platformPlayUrl.value);
  platformPlayLink.hidden = !destination;
  platformPlayLink.removeAttribute('href');
  platformPlayLink.textContent = '';
  platformPlayPreview.textContent = destination === undefined
    ? 'Enter a valid public HTTPS website without a login, port, fragment, or spaces.'
    : destination === null ? 'Play will be disabled.' : 'Website preview:';
  if (destination) {
    platformPlayLink.href = destination;
    platformPlayLink.textContent = destination;
  }
  updatePlatformPlayControls();
}

function clearPlatformPlay() {
  platformPlayRequest += 1;
  platformPlayPlatformCode = 'kemerbet';
  platformPlayLabels.clear();
  platformPlayLabels.set('kemerbet', 'KemerBet');
  platformPlayDrafts.clear();
  const option = document.createElement('option');
  option.value = 'kemerbet';
  option.textContent = 'KemerBet';
  platformPlayPlatform.replaceChildren(option);
  platformPlayPlatform.value = 'kemerbet';
  platformPlayRevision = undefined;
  platformPlaySavedUrl = undefined;
  platformPlayLoading = false;
  platformPlaySaving = false;
  platformPlayDirty = false;
  platformPlayUrl.value = '';
  platformPlayConfirmation.checked = false;
  platformPlaySaved.textContent = 'Sign in to load the saved link.';
  setPlatformPlayFeedback('');
  renderPlatformPlayPreview();
}

function validPlatformPlay(payload, platformCode = platformPlayPlatformCode) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).join(',') !== 'playDestination') return false;
  const value = payload.playDestination;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'destinationUrl,platformCode,revision,updatedAt' ||
      value.platformCode !== platformCode ||
      !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (value.destinationUrl !== null &&
        normalizedPlatformPlayUrl(value.destinationUrl) !== value.destinationUrl)) return false;
  if (value.revision === 0) return value.updatedAt === null;
  return typeof value.updatedAt === 'string' &&
    Number.isFinite(Date.parse(value.updatedAt)) &&
    new Date(value.updatedAt).toISOString() === value.updatedAt;
}

function renderSavedPlatformPlay(value) {
  platformPlayRevision = value.revision;
  platformPlaySavedUrl = value.destinationUrl;
  platformPlaySaved.textContent = 'Last confirmed ' + platformPlayLabel() + ' Play website: ' +
    (value.destinationUrl === null ? 'disabled' : value.destinationUrl) +
    '. Revision ' + value.revision +
    (value.updatedAt === null ? ' (launch setting).' : '. Updated ' + new Date(value.updatedAt).toLocaleString() + '.');
}

async function platformPlayRequestForSession(generation, platformCode, init) {
  await ensureFreshOwnerAccessToken();
  if (generation !== ownerAuthGeneration || !accessToken) throw new Error('signed_out');
  if (!platformPlayLabels.has(platformCode)) throw new Error('unknown_platform');
  const request = await beginDeadlineFetch('/v1/owner/platforms/' + platformCode + '/play', {
    ...init,
    cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + accessToken },
  }, OWNER_API_REQUEST_TIMEOUT_MS);
  if (generation !== ownerAuthGeneration || !accessToken) {
    request.deadline.cancel();
    request.deadline.finish();
    throw new Error('signed_out');
  }
  if (request.response.status !== 200) {
    request.deadline.cancel();
    request.deadline.finish();
    if (request.response.status === 401 || request.response.status === 403) {
      signOut('Your session is unavailable or is not an active Owner.');
      throw new Error('signed_out');
    }
    return { status: request.response.status };
  }
  const payload = await deadlineBoundResponse(request.response, request.deadline).json();
  return { status: 200, payload };
}

async function loadPlatformPlay() {
  if (!accessToken || platformPlayLoading || platformPlaySaving) return;
  const generation = ownerAuthGeneration;
  const platformCode = platformPlayPlatformCode;
  const requestId = ++platformPlayRequest;
  const current = () => generation === ownerAuthGeneration &&
    requestId === platformPlayRequest && platformCode === platformPlayPlatformCode && !!accessToken;
  platformPlayLoading = true;
  platformPlayRevision = undefined;
  platformPlayConfirmation.checked = false;
  setPlatformPlayFeedback('Loading saved Play website…');
  updatePlatformPlayControls();
  try {
    const result = await platformPlayRequestForSession(generation, platformCode, { method: 'GET' });
    if (!current()) return;
    if (result.status === 503 && platformCode !== 'kemerbet') {
      setPlatformPlayFeedback('The ' + platformPlayLabel() +
        ' Play setting is unavailable. This platform may be inactive; check its status and refresh before saving.');
      return;
    }
    if (result.status !== 200 || !validPlatformPlay(result.payload, platformCode))
      throw new Error('unavailable');
    renderSavedPlatformPlay(result.payload.playDestination);
    if (!platformPlayDirty) {
      platformPlayUrl.value = result.payload.playDestination.destinationUrl ?? '';
      platformPlayConfirmation.checked = false;
    }
    setPlatformPlayFeedback(platformPlayDirty
      ? 'Saved link refreshed. Your unsaved draft has been kept; review it before saving.'
      : 'Saved Play website loaded.');
  } catch (error) {
    if (current() && !isSignedOutError(error))
      setPlatformPlayFeedback('Play destination is temporarily unavailable. Refresh before saving.');
  } finally {
    if (current()) {
      platformPlayLoading = false;
      renderPlatformPlayPreview();
    }
  }
}

async function refreshPlatformPlay() {
  await Promise.all([loadPlatformPlayPlatforms(), loadPlatformPlay()]);
}

async function savePlatformPlay() {
  if (!accessToken || platformPlayLoading || platformPlaySaving) return;
  const platformCode = platformPlayPlatformCode;
  const destinationUrl = normalizedPlatformPlayUrl(platformPlayUrl.value);
  if (destinationUrl === undefined) {
    setPlatformPlayFeedback('Enter a valid public HTTPS website, or leave blank to disable Play.');
    return;
  }
  if (!platformPlayConfirmation.checked) {
    setPlatformPlayFeedback('Check the preview and confirm the website or disabling Play.');
    return;
  }
  if (platformPlayRevision === undefined) {
    setPlatformPlayFeedback('Refresh the saved link before saving.');
    return;
  }
  const generation = ownerAuthGeneration;
  const requestId = ++platformPlayRequest;
  const expectedRevision = platformPlayRevision;
  const previousUrl = platformPlaySavedUrl;
  const current = () => generation === ownerAuthGeneration &&
    requestId === platformPlayRequest && platformCode === platformPlayPlatformCode && !!accessToken;
  platformPlaySaving = true;
  setPlatformPlayFeedback('Saving Play website…');
  updatePlatformPlayControls();
  try {
    const result = await platformPlayRequestForSession(generation, platformCode, {
      method: 'POST', body: JSON.stringify({ destinationUrl, expectedRevision }),
    });
    if (!current()) return;
    if (result.status === 400) {
      setPlatformPlayFeedback('The website was not accepted. Check the full HTTPS URL and try again.');
      return;
    }
    if (result.status === 409) {
      platformPlayRevision = undefined;
      platformPlayConfirmation.checked = false;
      setPlatformPlayFeedback('The saved link changed elsewhere. Refresh, review your draft, and save again.');
      return;
    }
    if (result.status !== 200 || !validPlatformPlay(result.payload, platformCode) ||
        result.payload.playDestination.destinationUrl !== destinationUrl ||
        result.payload.playDestination.revision < expectedRevision ||
        (result.payload.playDestination.revision === expectedRevision && destinationUrl !== previousUrl))
      throw new Error('unconfirmed');
    renderSavedPlatformPlay(result.payload.playDestination);
    platformPlayDirty = false;
    platformPlayUrl.value = destinationUrl ?? '';
    platformPlayConfirmation.checked = false;
    setPlatformPlayFeedback(destinationUrl === null
      ? 'Saved. Play is disabled.' : 'Saved. Play now opens ' + destinationUrl + '.');
  } catch (error) {
    if (current() && !isSignedOutError(error)) {
      platformPlayRevision = undefined;
      platformPlayConfirmation.checked = false;
      setPlatformPlayFeedback('Saving could not be confirmed. Refresh before retrying; your draft has been kept.');
    }
  } finally {
    if (current()) {
      platformPlaySaving = false;
      renderPlatformPlayPreview();
    }
  }
}

function clearPlayerRequests() {
  playerRequestList.replaceChildren();
}

function clearAssociationCandidates() {
  playerAssociationList.replaceChildren();
}

function clearPlayerEligibility() {
  playerEligibilityList.replaceChildren();
  playerEligibilityCurrentList.replaceChildren();
  playerEligibilityCurrent.hidden = true;
}

function clearKemerbetReadinessCohort() {
  eligibleReadinessCohortPlayerCount = 0;
  readinessCohortPrepared = false;
  kemerbetReadinessCohortConfirmation.checked = false;
  kemerbetReadinessCohortButton.disabled = true;
  kemerbetReadinessCohortStatus.textContent =
    'Sign in to load the current eligible Player count.';
}

function clearReceivers() {
  receiverList.replaceChildren();
  receiverAccountReference.value = '';
  receiverForm.elements.accountHolderName.value = '';
  receiverConfirmation.checked = false;
  eligibleCbeUpgradeReceiver = undefined;
  loadedReceiverHistory = [];
  loadedReceiverHistoryReady = false;
  updateReceiverDisplayNameEditor();
  if (cbeUpgradeForm) {
    cbeUpgradePhone.value = '';
    cbeUpgradeConfirmation.checked = false;
    cbeUpgradeStatus.textContent = 'Refresh receiving-account history before preparing this upgrade.';
    cbeUpgradeSubmit.disabled = true;
  }
  setReceiverFeedback('');
}

function clearPaymentMethods() {
  depositAvailability = null;
  depositAvailabilityStatus.textContent = 'Sign in to check.';
  depositAvailabilityToggle.textContent = 'Checking…';
  depositAvailabilityToggle.disabled = true;
  paymentMethodsList.replaceChildren();
  paymentMethodsFeedback.textContent = 'Sign in to load payment methods.';
  onewinRouteControl = null;
  onewinRouteBusy = false;
  onewinRouteCard.hidden = true;
  onewinRouteToggle.disabled = true;
  onewinRouteStatus.textContent = '';
  kemerbetRouteControl = null;
  kemerbetRouteBusy = false;
  kemerbetRouteCard.hidden = true;
  kemerbetRouteToggle.disabled = true;
  kemerbetRouteStatus.textContent = '';
}

function updateKemerbetAgentProfileStatus() {
  if (!ownerAuthConfig) {
    kemerbetAgentProfileStatus.textContent = 'Sign in to check whether profile setup is required.';
  } else if (kemerbetAgentProfileLoadState === 'loading' ||
      kemerbetAgentProfileLoadState === 'unknown') {
    kemerbetAgentProfileStatus.textContent = 'Checking KemerBet lookup-profile readiness…';
  } else if (kemerbetAgentProfileLoadState === 'unavailable') {
    kemerbetAgentProfileStatus.textContent =
      'KemerBet lookup-profile readiness is unavailable. Do not prepare a profile or issue a lookup.';
  } else if (activeKemerbetAgentProfileId && !kemerbetRecoveryLaneKnown) {
    kemerbetAgentProfileStatus.textContent =
      'The authoritative KemerBet recovery lifecycle is being refreshed. Profile actions remain disabled until reconciliation completes.';
  } else if (readPendingKemerbetAgentProfileRequest()) {
    kemerbetAgentProfileStatus.textContent =
      'A prior no-money profile request is pending reconciliation. Prepare again to reuse its exact request ID and original reason.';
  } else if (!activeKemerbetAgentProfileId) {
    kemerbetAgentProfileStatus.textContent =
      'Profile setup is required before any signed exact-five lookup can be issued.';
  } else {
    kemerbetAgentProfileStatus.textContent =
      'One active no-money lookup profile is prepared. Exact-five readiness can now be checked.';
  }
}

function clearKemerbetAgentProfiles(loadState = 'unknown', invalidateProfileLoad = true) {
  if (invalidateProfileLoad) invalidateKemerbetAgentProfileLoads();
  activeKemerbetAgentProfileId = undefined;
  kemerbetAgentProfileLoadState = loadState;
  kemerbetRecoveryLaneKnown = false;
  kemerbetAgentProfileList.replaceChildren();
  kemerbetAgentRefreshButton.disabled = true;
  kemerbetAgentProfileConfirmation.checked = false;
  companionLookupConfirmation.checked = false;
  clearKemerbetSession();
  updateKemerbetAgentProfileStatus();
  updateCompanionLookupAvailability();
}

function clearKemerbetSession() {
  invalidateKemerbetLifecycleApplications();
  invalidateKemerbetAgentProfileMutations();
  activeKemerbetSessionMutationId = undefined;
  currentKemerbetSession = undefined;
  kemerbetSessionPollFailures = 0;
  kemerbetSessionReconnectNeeded = false;
  displayedKemerbetSessionGeneration = undefined;
  displayedKemerbetFrameSequence = 0;
  kemerbetInputPending = false;
  kemerbetInputLane = Promise.resolve();
  clearKemerbetPendingText();
  kemerbetSessionCanvas.hidden = true;
  const context = kemerbetSessionCanvas.getContext('2d');
  if (context) context.clearRect(0, 0, kemerbetSessionCanvas.width, kemerbetSessionCanvas.height);
  kemerbetSessionConfirmation.checked = false;
  kemerbetSessionConfirmation.disabled = false;
  kemerbetSessionCanvas.tabIndex = 0;
  kemerbetSessionStartButton.disabled = true;
  kemerbetSessionStopButton.disabled = true;
  kemerbetSessionStatus.textContent = activeKemerbetAgentProfileId
    ? 'Private sign-in service is stopped.'
    : 'Load an active KemerBet profile to check sign-in readiness.';
  applyKemerbetQuarantineMutationBoundary();
}

function clearPilot() {
  currentPilot = undefined;
  currentPilotLoaded = false;
  eligiblePilotPlayers = [];
  selectedPilotPlayerIds.clear();
  pilotCandidateList.replaceChildren();
  pilotStatusFacts.replaceChildren();
  pilotStatusPanel.hidden = true;
  pilotConfirmation.checked = false;
  pilotReadiness.textContent = 'Sign in to load the approved cohort.';
  pilotPrepareButton.disabled = true;
  clearTelebirrDevicePairingPackage();
  telebirrDevicePairingConfirmation.checked = false;
  telebirrDevicePairingStatus.textContent = 'Sign in to check pairing readiness.';
  telebirrDevicePairingButton.disabled = true;
}

function clearExecutionReadiness() {
  executionReadinessFacts.replaceChildren();
  executionReadinessStatus.textContent = 'Sign in to check execution readiness.';
}

function clearExecutionApprovals() {
  executionApprovalsList.replaceChildren();
  executionApprovalsStatus.textContent = 'Sign in to check the approval queue.';
  routineProcessingLoaded = false;
  routineProcessingState = undefined;
  routineProcessingStatus.textContent = 'Sign in to load the saved policy.';
  routineProcessingSave.disabled = true;
  routineProcessingStop.disabled = true;
}

function updateRoutineProcessingAvailability() {
  routineProcessingSave.disabled = !accessToken || !routineProcessingLoaded ||
    routineProcessingBusy || kemerbetAgentProfileLoadState !== 'loaded' || !activeKemerbetAgentProfileId;
  routineProcessingStop.disabled = !accessToken || !routineProcessingLoaded ||
    routineProcessingBusy || routineProcessingState?.configurationState !== 'authorized';
}

function readPendingRoutinePhoneChallengeRequestId() {
  if (pendingRoutinePhoneChallengeRequestId) return pendingRoutinePhoneChallengeRequestId;
  try {
    const stored = window.sessionStorage.getItem(ROUTINE_PHONE_CHALLENGE_REQUEST_STORAGE_KEY);
    if (validOwnerMutationRequestId(stored)) {
      pendingRoutinePhoneChallengeRequestId = stored;
      return stored;
    }
    window.sessionStorage.removeItem(ROUTINE_PHONE_CHALLENGE_REQUEST_STORAGE_KEY);
  } catch {
    // The in-memory request remains usable if browser storage is unavailable.
  }
  return undefined;
}

function clearPendingRoutinePhoneChallengeRequestId() {
  pendingRoutinePhoneChallengeRequestId = undefined;
  try { window.sessionStorage.removeItem(ROUTINE_PHONE_CHALLENGE_REQUEST_STORAGE_KEY); }
  catch { /* No persisted request is usable. */ }
}

function clearRoutinePhoneChallenge() {
  if (routinePhonePairingExpiryTimer !== undefined) window.clearTimeout(routinePhonePairingExpiryTimer);
  routinePhonePairingExpiryTimer = undefined;
  routinePhonePairing = undefined;
  routinePhoneChallengePackage.textContent = '';
  routinePhoneChallengeReceipt.hidden = true;
  routinePhoneProofInput.value = '';
  routinePhoneProofConfirmation.checked = false;
  pendingRoutinePhoneProofRequestId = undefined;
  updateRoutinePhonePairingAvailability();
}

function updateRoutinePhonePairingAvailability() {
  receiverSmsCodeButton.disabled = !accessToken || receiverSmsCodeBusy;
  if (!accessToken) {
    receiverSmsCodeValue.textContent = '';
    receiverSmsCodeWrap.hidden = true;
  }
  if (routinePhonePairing && Date.parse(routinePhonePairing.expiresAt) <= Date.now()) {
    clearPendingRoutinePhoneChallengeRequestId();
    clearRoutinePhoneChallenge();
    return;
  }
  const ready = Boolean(accessToken) && !routinePhonePairingBusy && !routinePhoneProofBusy;
  routinePhoneChallengeButton.disabled = !ready || !routinePhoneChallengeConfirmation.checked ||
    Boolean(routinePhonePairing);
  routinePhoneProofInput.disabled = !ready || !routinePhonePairing;
  routinePhoneProofButton.disabled = !ready || !routinePhonePairing ||
    !routinePhoneProofConfirmation.checked || routinePhoneProofInput.value.length === 0;
  routinePhonePairingStatus.textContent = !accessToken
    ? 'Sign in to prepare routine pairing.'
    : routinePhonePairing
      ? 'Routine challenge expires at ' + new Date(routinePhonePairing.expiresAt).toLocaleString() +
        '. This has not enrolled the phone.'
      : readPendingRoutinePhoneChallengeRequestId()
        ? 'An earlier challenge request may be pending. Create recovers that exact request only.'
        : 'Ready for a no-money routine phone challenge. No provider lookup or deposit will start.';
}

function clearRoutineReceipt() {
  routineEnrollmentReceipt = undefined;
  routineReceiptPackage.textContent = '';
  routineReceiptPackageWrap.hidden = true;
  routineReceiptStatus.textContent = '';
  routineReceiptButton.disabled = true;
  routineRevokeConfirmation.checked = false;
  routineRevokeButton.disabled = true;
  routineRevokeStatus.textContent = '';
}

function clearRoutinePhones() {
  routineActivePhones = [];
  routinePhonesSelect.replaceChildren();
  routinePhonesSelect.value = '';
  routinePhonesSelectLabel.hidden = true;
  routinePhonesStatus.textContent = '';
  routineRevokeConfirmation.checked = false;
  updateRoutineReceiptAvailability();
}

function updateRoutineReceiptAvailability() {
  if (routineEnrollmentReceipt && Date.parse(routineEnrollmentReceipt.validUntil) <= Date.now()) {
    clearRoutineReceipt();
  }
  const selectedPhone = routineActivePhones.find((phone) =>
    phone.enrollmentId === routinePhonesSelect.value);
  routineReceiptButton.disabled = !accessToken || routineReceiptBusy || routinePhonesBusy ||
    routineRevokeBusy || !selectedPhone || !routineReceiptConfirmation.checked;
  routinePhonesLoadButton.disabled = !accessToken || routinePhonesBusy || routineRevokeBusy;
  routineRevokeButton.disabled = !accessToken || routineReceiptBusy || routinePhonesBusy ||
    routineRevokeBusy || !(selectedPhone || routineEnrollmentReceipt) ||
    !routineRevokeConfirmation.checked;
}

async function loadRoutinePhones() {
  if (!accessToken || routinePhonesBusy || routineRevokeBusy) return;
  const generation = ownerAuthGeneration;
  routinePhonesBusy = true;
  clearRoutinePhones();
  routinePhonesStatus.textContent = 'Loading active routine phones…';
  try {
    const response = await ownerRequest('/v1/owner/routine-telebirr-phones', { method: 'GET' });
    if (!accessToken || ownerAuthGeneration !== generation) return;
    if (response.status !== 200) {
      routinePhonesStatus.textContent = 'Active phone inventory is unavailable. No phone was changed.';
      return;
    }
    const inventory = await response.json();
    if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory) ||
        Object.keys(inventory).sort().join(',') !==
          'assignmentPollingAllowed,moneyMovementAllowed,phones' ||
        inventory.assignmentPollingAllowed !== false ||
        inventory.moneyMovementAllowed !== false || !Array.isArray(inventory.phones) ||
        inventory.phones.length > 100 || inventory.phones.some((phone) =>
          !phone || typeof phone !== 'object' || Array.isArray(phone) ||
          Object.keys(phone).sort().join(',') !==
            'deviceId,deviceKeyId,enrollmentId,validUntil' ||
          typeof phone.deviceId !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(phone.deviceId) ||
          typeof phone.deviceKeyId !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(phone.deviceKeyId) ||
          typeof phone.enrollmentId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(phone.enrollmentId) ||
          typeof phone.validUntil !== 'string' ||
          !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$/.test(phone.validUntil) ||
          !Number.isFinite(Date.parse(phone.validUntil)) ||
          Date.parse(phone.validUntil) <= Date.now())) {
      routinePhonesStatus.textContent = 'Phone inventory response was invalid. No phone was changed.';
      return;
    }
    if (new Set(inventory.phones.map((phone) => phone.enrollmentId)).size !==
        inventory.phones.length) {
      routinePhonesStatus.textContent = 'Phone inventory response was invalid. No phone was changed.';
      return;
    }
    if (!accessToken || ownerAuthGeneration !== generation) return;
    routineActivePhones = inventory.phones;
    const options = inventory.phones.map((phone) => {
      const option = document.createElement('option');
      option.value = phone.enrollmentId;
      option.textContent = phone.deviceId + ' · ' + phone.deviceKeyId + ' · ' +
        phone.enrollmentId + (phone.validUntil.startsWith('9999-')
          ? ' · No expiration' : ' · until ' + new Date(phone.validUntil).toLocaleString());
      return option;
    });
    routinePhonesSelect.replaceChildren(...options);
    routinePhonesSelect.value = '';
    routinePhonesSelectLabel.hidden = inventory.phones.length === 0;
    routinePhonesStatus.textContent = inventory.phones.length === 0
      ? 'No active Owner-linked routine phone enrollment was found.'
      : inventory.phones.length + ' active paired phone(s) found. Select the exact one before revoking it.';
  } catch (error) {
    if (accessToken && ownerAuthGeneration === generation && !isSignedOutError(error)) {
      routinePhonesStatus.textContent = 'Active phone inventory is unavailable. No phone was changed.';
    }
  } finally {
    if (ownerAuthGeneration === generation) {
      routinePhonesBusy = false;
      updateRoutineReceiptAvailability();
    }
  }
}

function validRoutineSignedReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !==
        'assignmentPollingAllowed,financialActionAllowed,moneyMovementAllowed,receiptPackage,validUntil' ||
      value.assignmentPollingAllowed !== false || value.financialActionAllowed !== false ||
      value.moneyMovementAllowed !== false || typeof value.receiptPackage !== 'string' ||
      value.receiptPackage.length > 4096 ||
      !value.receiptPackage.startsWith('fetanagent-routine-enrollment-receipt-v1.') ||
      typeof value.validUntil !== 'string' || !Number.isFinite(Date.parse(value.validUntil)) ||
      new Date(value.validUntil).toISOString() !== value.validUntil) return undefined;
  const decoded = strictBase64UrlText(value.receiptPackage.slice(
    'fetanagent-routine-enrollment-receipt-v1.'.length));
  if (!decoded) return undefined;
  try {
    const receipt = JSON.parse(decoded);
    if (receipt?.protocolMode !== 'routine_enrollment_receipt_v1' ||
        receipt?.body?.protocolMode !== 'routine_enrollment_receipt_v1' ||
        receipt?.body?.validUntil !== value.validUntil ||
        receipt?.body?.assignmentPollingAllowed !== false ||
        receipt?.body?.financialActionAllowed !== false ||
        receipt?.body?.moneyMovementAllowed !== false ||
        typeof receipt?.body?.enrollmentId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          receipt.body.enrollmentId)) return undefined;
    return { ...value, enrollmentId: receipt.body.enrollmentId };
  } catch { return undefined; }
}

async function retrieveRoutineReceipt() {
  const selectedPhone = routineActivePhones.find((phone) =>
    phone.enrollmentId === routinePhonesSelect.value);
  if (!accessToken || routineReceiptBusy || routineRevokeBusy ||
      !selectedPhone || !routineReceiptConfirmation.checked) return;
  if (!window.confirm('Retrieve the signed receipt for the selected no-money phone enrollment? This does not enable TeleBirr polling or deposits.')) return;
  const generation = ownerAuthGeneration;
  const requestId = crypto.randomUUID();
  routineReceiptBusy = true;
  clearRoutineReceipt();
  updateRoutineReceiptAvailability();
  try {
    const response = await ownerRequest('/v1/owner/routine-telebirr-enrollment-receipt', {
      method: 'POST', headers: { 'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-routine-telebirr-pairing-v1', 'x-idempotency-key': requestId },
      body: JSON.stringify({
        confirmation: 'owner_confirmed_existing_routine_enrollment_receipt_only_no_money',
        enrollmentId: selectedPhone.enrollmentId,
        requestId,
      }),
    });
    if (!accessToken || ownerAuthGeneration !== generation) return;
    if (response.status !== 200) {
      routineReceiptStatus.textContent = response.status === 409
        ? 'The receipt signer or active phone enrollment is not ready yet. No money action occurred.'
        : 'Receipt retrieval is unavailable. No money action occurred.';
      return;
    }
    const receipt = validRoutineSignedReceipt(await response.json());
    if (!accessToken || ownerAuthGeneration !== generation) return;
    if (!receipt || receipt.enrollmentId !== selectedPhone.enrollmentId ||
        Date.parse(receipt.validUntil) <= Date.now()) {
      routineReceiptStatus.textContent = 'The receipt response was invalid or expired. Do not use it.';
      return;
    }
    routineEnrollmentReceipt = receipt;
    routineReceiptPackage.textContent = receipt.receiptPackage;
    routineReceiptPackageWrap.hidden = false;
    routineReceiptStatus.textContent = 'Signed no-money receipt ready until ' +
      new Date(receipt.validUntil).toLocaleString() + '. Transfer it directly to the paired phone.';
  } catch (error) {
    if (accessToken && ownerAuthGeneration === generation && !isSignedOutError(error)) {
      routineReceiptStatus.textContent = 'Receipt retrieval could not be confirmed. Retry safely; no money moved.';
    }
  } finally {
    if (ownerAuthGeneration === generation) {
      routineReceiptBusy = false;
      updateRoutineReceiptAvailability();
    }
  }
}

async function revokeRoutinePhoneEnrollment() {
  const selectedPhone = routineActivePhones.find((phone) =>
    phone.enrollmentId === routinePhonesSelect.value);
  if (!accessToken || routineReceiptBusy || routineRevokeBusy ||
      routinePhonesBusy || !(selectedPhone || routineEnrollmentReceipt) ||
      !routineRevokeConfirmation.checked) return;
  if (!window.confirm('Permanently revoke this exact routine phone enrollment? The server will reject new routine lookup issuance for it. No deposit or money action will start.')) return;
  const generation = ownerAuthGeneration;
  const enrollmentId = selectedPhone?.enrollmentId || routineEnrollmentReceipt.enrollmentId;
  const requestId = crypto.randomUUID();
  routineRevokeBusy = true;
  routineRevokeStatus.textContent = 'Revoking this routine phone enrollment…';
  updateRoutineReceiptAvailability();
  try {
    const response = await ownerRequest('/v1/owner/routine-telebirr-phone:revoke', {
      method: 'POST', headers: { 'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-routine-telebirr-pairing-v1', 'x-idempotency-key': requestId },
      body: JSON.stringify({
        confirmation: 'owner_confirmed_exact_routine_phone_revocation', enrollmentId, requestId,
      }),
    });
    if (!accessToken || ownerAuthGeneration !== generation) return;
    if (response.status !== 200) {
      routineRevokeStatus.textContent = 'Phone revocation could not be confirmed. Retry with the same phone receipt; no money action occurred.';
      return;
    }
    const result = await response.json();
    if (!result || typeof result !== 'object' || Array.isArray(result) ||
        Object.keys(result).sort().join(',') !==
          'alreadyRevoked,assignmentPollingAllowed,enrollmentId,moneyMovementAllowed,revokedAt' ||
        typeof result.alreadyRevoked !== 'boolean' || result.assignmentPollingAllowed !== false ||
        result.moneyMovementAllowed !== false || result.enrollmentId !== enrollmentId ||
        typeof result.revokedAt !== 'string' || !Number.isFinite(Date.parse(result.revokedAt))) {
      routineRevokeStatus.textContent = 'Revocation response was invalid. Stop and verify before trying another phone.';
      return;
    }
    clearRoutineReceipt();
    clearRoutinePhones();
    routineRevokeStatus.textContent = 'This routine phone enrollment was revoked at ' +
      new Date(result.revokedAt).toLocaleString() + '. No deposit or money action occurred.';
  } catch (error) {
    if (accessToken && ownerAuthGeneration === generation && !isSignedOutError(error)) {
      routineRevokeStatus.textContent = 'Phone revocation could not be confirmed. Retry with the same phone receipt; no money action occurred.';
    }
  } finally {
    if (ownerAuthGeneration === generation) {
      routineRevokeBusy = false;
      updateRoutineReceiptAvailability();
    }
  }
}

function validRoutinePhoneChallengeReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !==
        'alreadyIssued,assignmentPollingAllowed,challengePackage,enrollmentAllowed,expiresAt,moneyMovementAllowed,pairingOnly' ||
      typeof value.alreadyIssued !== 'boolean' || value.assignmentPollingAllowed !== false ||
      value.enrollmentAllowed !== false || value.moneyMovementAllowed !== false ||
      value.pairingOnly !== true || typeof value.challengePackage !== 'string' ||
      value.challengePackage.length > 1_024 ||
      !value.challengePackage.startsWith('fetanagent-routine-pairing-v1.') ||
      typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt)) ||
      new Date(value.expiresAt).toISOString() !== value.expiresAt) return undefined;
  const encoded = value.challengePackage.slice('fetanagent-routine-pairing-v1.'.length);
  const decoded = strictBase64UrlText(encoded);
  if (!decoded) return undefined;
  try {
    const challenge = JSON.parse(decoded);
    if (!challenge || typeof challenge !== 'object' || Array.isArray(challenge) ||
        Object.keys(challenge).sort().join(',') !==
          'contractVersion,expectedReceiverNameDigest,expiresAt,issuedAt,pairingId,pairingNonceDigest,protocolMode,providerCode,receiverProfileDigest,receiverRevisionId,receiverVersion' ||
        challenge.contractVersion !== 1 || challenge.providerCode !== 'telebirr' ||
        challenge.protocolMode !== 'routine_device_pairing_v1' ||
        !validOwnerMutationRequestId(challenge.pairingId) ||
        !validOwnerMutationRequestId(challenge.receiverRevisionId) ||
        !Number.isInteger(challenge.receiverVersion) || challenge.receiverVersion < 1 ||
        ![challenge.pairingNonceDigest, challenge.receiverProfileDigest,
          challenge.expectedReceiverNameDigest].every((digest) =>
            typeof digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(digest)) ||
        challenge.expiresAt !== value.expiresAt ||
        typeof challenge.issuedAt !== 'string' ||
        Date.parse(challenge.expiresAt) - Date.parse(challenge.issuedAt) > 43_200_000 ||
        Date.parse(challenge.expiresAt) <= Date.parse(challenge.issuedAt)) return undefined;
    return { challengePackage: value.challengePackage, expiresAt: value.expiresAt,
      pairingId: challenge.pairingId, alreadyIssued: value.alreadyIssued };
  } catch { return undefined; }
}

function validRoutinePhoneEnrollmentReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !==
        'alreadyEnrolled,assignmentPollingAllowed,enrollmentId,moneyMovementAllowed,pairingOnly,validUntil' ||
      typeof value.alreadyEnrolled !== 'boolean' || value.assignmentPollingAllowed !== false ||
      value.moneyMovementAllowed !== false || value.pairingOnly !== true ||
      !validOwnerMutationRequestId(value.enrollmentId) ||
      typeof value.validUntil !== 'string' || !Number.isFinite(Date.parse(value.validUntil)) ||
      new Date(value.validUntil).toISOString() !== value.validUntil) return undefined;
  return value;
}

async function issueRoutinePhoneChallenge() {
  if (!accessToken || routinePhonePairing || routinePhonePairingBusy ||
      !routinePhoneChallengeConfirmation.checked) return;
  if (!window.confirm('Create a twelve-hour routine-only phone challenge? This does not permit polling, provider lookup, deposits, or money movement.')) return;
  const generation = ownerAuthGeneration;
  const requestId = readPendingRoutinePhoneChallengeRequestId() ?? crypto.randomUUID();
  pendingRoutinePhoneChallengeRequestId = requestId;
  try { window.sessionStorage.setItem(ROUTINE_PHONE_CHALLENGE_REQUEST_STORAGE_KEY, requestId); }
  catch { /* Keep the exact request in memory. */ }
  routinePhonePairingBusy = true;
  updateRoutinePhonePairingAvailability();
  try {
    const response = await ownerRequest('/v1/owner/routine-telebirr-pairing-challenge', {
      method: 'POST', headers: { 'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-routine-telebirr-pairing-v1', 'x-idempotency-key': requestId },
      body: JSON.stringify({ confirmation: 'owner_confirmed_routine_pairing_challenge_only_no_money', requestId }),
    });
    if (!accessToken || ownerAuthGeneration !== generation) return;
    if (response.status !== 200 && response.status !== 201) {
      if ([400, 403, 409].includes(response.status)) clearPendingRoutinePhoneChallengeRequestId();
      throw new Error('routine_phone_challenge');
    }
    const receipt = validRoutinePhoneChallengeReceipt(await response.json());
    if (!accessToken || ownerAuthGeneration !== generation) return;
    if (!receipt || (response.status === 200) !== receipt.alreadyIssued ||
        Date.parse(receipt.expiresAt) <= Date.now()) throw new Error('routine_phone_challenge_receipt');
    routinePhonePairing = receipt;
    routinePhoneChallengePackage.textContent = receipt.challengePackage;
    routinePhoneChallengeReceipt.hidden = false;
    routinePhonePairingExpiryTimer = window.setTimeout(() => {
      clearPendingRoutinePhoneChallengeRequestId(); clearRoutinePhoneChallenge();
    }, Date.parse(receipt.expiresAt) - Date.now());
    routinePhoneEnrollmentStatus.textContent = 'Challenge ready. The phone is not yet enrolled.';
  } catch (error) {
    if (accessToken && ownerAuthGeneration === generation && !isSignedOutError(error)) {
      routinePhoneEnrollmentStatus.textContent =
        'Challenge was not confirmed. If the request was interrupted, create again to recover the same challenge; no money moved.';
    }
  } finally {
    if (ownerAuthGeneration === generation) {
      routinePhonePairingBusy = false;
      updateRoutinePhonePairingAvailability();
    }
  }
}

async function submitRoutinePhoneProof() {
  if (!accessToken || !routinePhonePairing || routinePhoneProofBusy ||
      !routinePhoneProofConfirmation.checked) return;
  const raw = routinePhoneProofInput.value.trim();
  if (raw.length < 1 || raw.length > 4_096) return;
  let proof;
  try {
    proof = JSON.parse(raw);
    if (!proof || typeof proof !== 'object' || Array.isArray(proof) ||
        proof.body?.pairingId !== routinePhonePairing.pairingId) throw new Error('proof_mismatch');
  } catch {
    routinePhoneEnrollmentStatus.textContent = 'The proof is invalid or belongs to another challenge. No request was sent.';
    return;
  }
  if (!window.confirm('Verify this signed proof and enroll only this phone key for receiver SMS evidence? This does not change deposit switches, issue assignments, or credit a Player.')) return;
  const generation = ownerAuthGeneration;
  const requestId = pendingRoutinePhoneProofRequestId ?? crypto.randomUUID();
  pendingRoutinePhoneProofRequestId = requestId;
  routinePhoneProofBusy = true;
  updateRoutinePhonePairingAvailability();
  try {
    const response = await ownerRequest('/v1/owner/routine-telebirr-pairing-proof', {
      method: 'POST', headers: { 'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-routine-telebirr-pairing-v1', 'x-idempotency-key': requestId },
      body: JSON.stringify({ confirmation: 'owner_confirmed_routine_pairing_proof_only_no_money', proof, requestId }),
    });
    if (!accessToken || ownerAuthGeneration !== generation) return;
    if (response.status !== 200 && response.status !== 201) {
      if ([400, 403].includes(response.status)) pendingRoutinePhoneProofRequestId = undefined;
      throw new Error('routine_phone_proof');
    }
    const receipt = validRoutinePhoneEnrollmentReceipt(await response.json());
    if (!accessToken || ownerAuthGeneration !== generation) return;
    if (!receipt || (response.status === 200) !== receipt.alreadyEnrolled) {
      throw new Error('routine_phone_enrollment_receipt');
    }
    clearPendingRoutinePhoneChallengeRequestId();
    clearRoutinePhoneChallenge();
    routinePhoneChallengeConfirmation.checked = false;
    routinePhoneEnrollmentStatus.textContent = 'Receiver SMS phone enrollment confirmed until ' +
      new Date(receipt.validUntil).toLocaleString() + '. Enrollment ID: ' + receipt.enrollmentId +
      '. Deposit switches were not changed and no money moved.';
  } catch (error) {
    if (accessToken && ownerAuthGeneration === generation && !isSignedOutError(error)) {
      routinePhoneEnrollmentStatus.textContent =
        'Proof submission could not be confirmed. Retry the exact same proof before this challenge expires; do not create another challenge to guess the result.';
    }
  } finally {
    if (ownerAuthGeneration === generation) {
      routinePhoneProofBusy = false;
      updateRoutinePhonePairingAvailability();
    }
  }
}

function renderRoutineProcessing(value) {
  const expectedPolicy = {
    mode: 'routine_production', version: 1, provider: 'telebirr', platformCode: 'kemerbet',
    currencyCode: 'ETB', minimumAmountMinor: 2500, maximumAmountMinor: 2500000,
    freshnessWindowSeconds: 3600, playerScope: 'all_active_deposit_eligible',
    playerOwnershipRequired: false, dailyQuotaMinor: null, successfulDepositQuota: null,
    maxConcurrentDeposits: 1, amountSource: 'official_receipt_settled_amount',
  };
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).sort().join(',') !==
      'authorizationId,authorizedAt,changedAt,configurationState,executionEnabled,platformAgentAccountId,policy,revision' ||
    !['not_configured', 'authorized', 'stopped'].includes(value.configurationState) ||
    typeof value.executionEnabled !== 'boolean' ||
    (value.configurationState !== 'authorized' && value.executionEnabled !== false) ||
    (value.authorizationId === null
      ? value.configurationState === 'authorized' || value.authorizedAt !== null ||
        value.platformAgentAccountId !== null || value.revision !== null || value.policy !== null ||
        (value.configurationState === 'not_configured' ? value.changedAt !== null :
          typeof value.changedAt !== 'string' || !Number.isFinite(Date.parse(value.changedAt)))
      : value.configurationState === 'not_configured' ||
        typeof value.authorizationId !== 'string' || typeof value.platformAgentAccountId !== 'string' ||
        typeof value.revision !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value.revision) ||
        BigInt(value.revision) > 9223372036854775807n ||
        typeof value.authorizedAt !== 'string' || !Number.isFinite(Date.parse(value.authorizedAt)) ||
        typeof value.changedAt !== 'string' || !Number.isFinite(Date.parse(value.changedAt)) ||
        Date.parse(value.changedAt) < Date.parse(value.authorizedAt) ||
        !value.policy || Array.isArray(value.policy) ||
        Object.keys(value.policy).sort().join(',') !== Object.keys(expectedPolicy).sort().join(',') ||
        Object.entries(expectedPolicy).some(([key, expected]) => value.policy[key] !== expected))) {
    throw new Error('routine_processing');
  }
  routineProcessingState = value;
  routineProcessingLoaded = true;
  routineProcessingStatus.textContent = value.configurationState === 'authorized'
    ? 'Persistent policy saved; no expiry. Routine operator transport ' +
      (value.executionEnabled ? 'active' : 'inactive') +
      '. Payment switches are separate. Last authorized ' + new Date(value.changedAt).toLocaleString() + '.'
    : value.configurationState === 'stopped'
      ? 'Routine policy stopped. Payment evidence and queued jobs are preserved; no execution is enabled.'
      : 'No routine policy saved. Execution is not enabled.';
  updateRoutineProcessingAvailability();
}

async function loadRoutineProcessing() {
  if (!accessToken || routineProcessingBusy) return;
  const selectedGeneration = ownerAuthGeneration;
  routineProcessingBusy = true;
  routineProcessingRefresh.disabled = true;
  updateRoutineProcessingAvailability();
  try {
    const response = await ownerRequest('/v1/owner/routine-telebirr-processing', { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('routine_processing');
    const payload = await response.json();
    if (!accessToken || ownerAuthGeneration !== selectedGeneration) return;
    renderRoutineProcessing(payload.configuration);
  } catch (error) {
    if (accessToken && ownerAuthGeneration === selectedGeneration && !isSignedOutError(error)) {
      routineProcessingLoaded = false;
      routineProcessingState = undefined;
      routineProcessingStatus.textContent = 'Routine policy controls are not available yet. Execution is not enabled.';
    }
  } finally {
    routineProcessingBusy = false;
    routineProcessingRefresh.disabled = false;
    updateRoutineProcessingAvailability();
  }
}

async function mutateRoutineProcessing(operation) {
  if (!accessToken || !routineProcessingLoaded || routineProcessingBusy ||
    !['save', 'stop'].includes(operation) ||
    (operation === 'stop' && routineProcessingState?.configurationState !== 'authorized') ||
    (operation === 'save' && (kemerbetAgentProfileLoadState !== 'loaded' || !activeKemerbetAgentProfileId))) return;
  if (operation === 'save' && !window.confirm(
    'Save a persistent routine TeleBirr policy: 25–25,000 ETB, any active eligible Player, no daily or count quota, one deposit at a time? Saving does not turn payment switches live, but can resume processing if they are already live. Confirm they are off before reauthorizing a paused policy.'
  )) return;
  const selectedGeneration = ownerAuthGeneration;
  const requestId = crypto.randomUUID();
  routineProcessingBusy = true;
  routineProcessingRefresh.disabled = true;
  updateRoutineProcessingAvailability();
  try {
    const response = await ownerRequest('/v1/owner/routine-telebirr-processing/' + operation, {
      method: 'POST', headers: { 'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-routine-telebirr-processing-v1', 'x-idempotency-key': requestId },
      body: JSON.stringify(operation === 'save' ? { requestId, platformAgentAccountId: activeKemerbetAgentProfileId } : { requestId }),
    });
    if (!response.ok) throw new Error('routine_processing');
    const payload = await response.json();
    if (!accessToken || ownerAuthGeneration !== selectedGeneration) return;
    renderRoutineProcessing(payload.configuration);
  } catch (error) {
    if (accessToken && ownerAuthGeneration === selectedGeneration && !isSignedOutError(error)) {
      routineProcessingLoaded = false;
      routineProcessingStatus.textContent = 'The policy change could not be confirmed. Refresh policy before trying again; it did not enable execution.';
    }
  } finally {
    routineProcessingBusy = false;
    routineProcessingRefresh.disabled = false;
    updateRoutineProcessingAvailability();
  }
}

function validExecutionReadiness(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !==
        'activationAvailable,cancelledUntouchedJobs,companionExecutionDisabled,customerResolutionPending,effectiveTrustedEpochAvailable,executionCapabilityDormant,financialSwitchesDisabled,identifiersRedacted,nextAction,openExecutionReviews,openJobs,pilotState,readOnly,untouchedQueuedJobs') return false;
  const actions = [
    'safety_review', 'queue_reconciliation', 'customer_resolution_pending',
    'pilot_review', 'trusted_activation_review', 'release_and_owner_review',
  ];
  const counts = [
    value.openJobs, value.untouchedQueuedJobs, value.cancelledUntouchedJobs,
    value.openExecutionReviews,
  ];
  return value.readOnly === true && value.identifiersRedacted === true &&
    value.activationAvailable === false &&
    ['none', 'draft', 'armed', 'stopped'].includes(value.pilotState) &&
    actions.includes(value.nextAction) &&
    counts.every((count) => Number.isSafeInteger(count) && count >= 0 && count <= 2) &&
    typeof value.customerResolutionPending === 'boolean' &&
    typeof value.financialSwitchesDisabled === 'boolean' &&
    typeof value.companionExecutionDisabled === 'boolean' &&
    typeof value.executionCapabilityDormant === 'boolean' &&
    typeof value.effectiveTrustedEpochAvailable === 'boolean';
}

async function loadExecutionReadiness() {
  executionReadinessRefresh.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/companion-execution/readiness', {
      method: 'GET', headers: {},
    });
    if (!response.ok) throw new Error('execution_readiness');
    const payload = await response.json();
    if (!payload || !validExecutionReadiness(payload.readiness)) {
      throw new Error('execution_readiness');
    }
    const status = payload.readiness;
    const guidance = {
      safety_review: 'Execution boundary needs operator safety review.',
      queue_reconciliation: 'A queued or leased job needs operator reconciliation.',
      customer_resolution_pending: 'A paid stopped-pilot case needs customer resolution before a new activation.',
      pilot_review: 'No armed pilot is ready for execution review.',
      trusted_activation_review: 'Trusted activation authority needs a separate review.',
      release_and_owner_review: 'Release and Owner authorization are still required. This page cannot activate execution.',
    };
    executionReadinessStatus.textContent = guidance[status.nextAction];
    executionReadinessFacts.replaceChildren();
    for (const [label, value] of [
      ['Pilot', status.pilotState],
      ['Open jobs', String(status.openJobs)],
      ['Untouched queued jobs', String(status.untouchedQueuedJobs)],
      ['Cancelled untouched jobs', String(status.cancelledUntouchedJobs)],
      ['Open execution reviews', String(status.openExecutionReviews)],
      ['Financial switches', status.financialSwitchesDisabled ? 'Disabled' : 'Needs review'],
      ['Companion execution', status.companionExecutionDisabled ? 'Disabled' : 'Needs review'],
      ['Execution capability', status.executionCapabilityDormant ? 'Dormant' : 'Needs review'],
      ['Trusted activation', status.effectiveTrustedEpochAvailable ? 'Present' : 'Unavailable'],
      ['Activation on this page', 'Unavailable'],
    ]) {
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = label;
      detail.textContent = value;
      executionReadinessFacts.append(term, detail);
    }
  } catch (error) {
    executionReadinessFacts.replaceChildren();
    if (!isSignedOutError(error)) {
      executionReadinessStatus.textContent = 'Execution readiness is unavailable. No activation is possible here.';
    }
  } finally {
    executionReadinessRefresh.disabled = false;
  }
}

function validPendingExecution(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort().join(',');
  if (keys !== 'amountMinor,currencyCode,executionJobId,playerId,queuedAt,verifiedAt' &&
      keys !== 'amountMinor,approvalExpiresAt,approvedAt,currencyCode,executionJobId,playerId,queuedAt,verifiedAt') {
    return false;
  }
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.executionJobId) &&
    typeof value.playerId === 'string' && value.playerId.length > 0 &&
    value.amountMinor === '2500' && value.currencyCode === 'ETB' &&
    Number.isFinite(Date.parse(value.queuedAt)) &&
    Number.isFinite(Date.parse(value.verifiedAt)) &&
    (value.approvedAt === undefined ||
      (Number.isFinite(Date.parse(value.approvedAt)) &&
       Number.isFinite(Date.parse(value.approvalExpiresAt))));
}

async function approvePendingExecution(job) {
  if (!window.confirm(
    'Approve one verified 25 ETB deposit to Player ' + job.playerId +
    '? The paired Windows companion may perform the KemerBet Transfer once. ' +
    'Do not approve unless the displayed Player and amount are correct.'
  )) return;
  executionApprovalsStatus.textContent = 'Recording one-deposit approval…';
  try {
    const requestId = window.crypto.randomUUID();
    const response = await ownerRequest(
      '/v1/owner/telebirr-execution/approvals/' + encodeURIComponent(job.executionJobId),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-fetanagent-owner-csrf': 'owner-telebirr-execution-approval-v1',
          'x-idempotency-key': requestId,
        },
        body: JSON.stringify({ requestId }),
      },
    );
    if (response.status === 409) {
      executionApprovalsStatus.textContent =
        'This deposit is not ready. Refresh the queue and execution status.';
      return;
    }
    if (!response.ok) throw new Error('execution_approval');
    const payload = await response.json();
    if (!payload || !payload.approval ||
        typeof payload.approval.approvedAt !== 'string' ||
        typeof payload.approval.expiresAt !== 'string' ||
        typeof payload.approval.alreadyApproved !== 'boolean') {
      throw new Error('execution_approval');
    }
    executionApprovalsStatus.textContent =
      'One deposit approved. The companion will process it only while live authority remains valid.';
    await loadExecutionApprovals();
  } catch (error) {
    if (!isSignedOutError(error)) {
      executionApprovalsStatus.textContent =
        'Approval could not be confirmed. Refresh before trying again.';
    }
  }
}

async function loadExecutionApprovals() {
  executionApprovalsRefresh.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/telebirr-execution/approvals?limit=25', {
      method: 'GET', headers: {},
    });
    if (!response.ok) throw new Error('execution_approvals');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.jobs) || payload.jobs.length > 25 ||
        !payload.jobs.every(validPendingExecution)) {
      throw new Error('execution_approvals');
    }
    executionApprovalsList.replaceChildren();
    if (payload.jobs.length === 0) {
      executionApprovalsStatus.textContent = 'No verified deposits are waiting for approval.';
      return;
    }
    executionApprovalsStatus.textContent =
      payload.jobs.length === 1 ? 'One verified deposit is queued.' :
      String(payload.jobs.length) + ' verified deposits are queued. Approve only one at a time.';
    for (const job of payload.jobs) {
      const card = document.createElement('article');
      card.className = 'request-card';
      const title = document.createElement('h3');
      title.textContent = 'Player ' + job.playerId + ' · 25 ETB';
      const detail = document.createElement('p');
      detail.className = 'request-meta';
      detail.textContent = 'Verified ' + new Date(job.verifiedAt).toLocaleString();
      card.append(title, detail);
      if (job.approvedAt) {
        const status = document.createElement('p');
        status.className = 'request-meta';
        status.textContent = 'Approved · valid until ' +
          new Date(job.approvalExpiresAt).toLocaleString();
        card.append(status);
      } else {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Approve this one deposit';
        button.addEventListener('click', () => approvePendingExecution(job));
        card.append(button);
      }
      executionApprovalsList.append(card);
    }
  } catch (error) {
    executionApprovalsList.replaceChildren();
    if (!isSignedOutError(error)) {
      executionApprovalsStatus.textContent =
        'Approval queue is unavailable. No approval was issued.';
    }
  } finally {
    executionApprovalsRefresh.disabled = false;
  }
}

function clearTelebirrDevicePairingPackage() {
  if (telebirrDevicePairingExpiryTimer !== undefined) {
    window.clearTimeout(telebirrDevicePairingExpiryTimer);
  }
  telebirrDevicePairingExpiryTimer = undefined;
  currentTelebirrDevicePairing = undefined;
  telebirrDevicePairingPackage.textContent = '';
  telebirrDevicePairingReceipt.hidden = true;
}

function clearCompanionDevicePairingPackage() {
  if (companionDevicePairingExpiryTimer !== undefined) {
    window.clearTimeout(companionDevicePairingExpiryTimer);
  }
  companionDevicePairingExpiryTimer = undefined;
  currentCompanionDevicePairing = undefined;
  companionDevicePairingPackage.textContent = '';
  companionDevicePairingReceipt.hidden = true;
}

function clearDepositIntake() {
  depositIntakeList.replaceChildren();
}

function clearReceiverChangeReviews() {
  receiverChangeReviewList.replaceChildren();
  receiverChangeReviewCursor = undefined;
  receiverChangeReviewOlder.hidden = true;
}

function clearOwnerRefreshTimer() {
  if (ownerRefreshTimer !== undefined) window.clearTimeout(ownerRefreshTimer);
  ownerRefreshTimer = undefined;
}

function clearOwnerIdleTimers() {
  if (ownerIdleTimer !== undefined) window.clearTimeout(ownerIdleTimer);
  if (ownerWarningTimer !== undefined) window.clearTimeout(ownerWarningTimer);
  ownerIdleTimer = undefined;
  ownerWarningTimer = undefined;
  ownerSessionWarning.hidden = true;
}

function ownerDeadline() {
  return Math.min(ownerSessionExpiresAt || 0, ownerAbsoluteExpiresAt || 0);
}

function renderOwnerSessionStatus() {
  ownerSessionStatus.textContent = 'Inactive sign-out: ' +
    new Date(ownerSessionExpiresAt).toLocaleString() + '. Sign-in limit: ' +
    new Date(ownerAbsoluteExpiresAt).toLocaleString() + '.';
}

function ownerExpiryMessage() {
  return Date.now() >= (ownerAbsoluteExpiresAt || 0)
    ? 'Your seven-day Owner sign-in limit ended. Sign in again to continue.'
    : 'Your Owner page was inactive for twelve hours. Sign in again to continue.';
}

function scheduleOwnerIdleTimers() {
  clearOwnerIdleTimers();
  if (!accessToken || !ownerSessionExpiresAt || !ownerAbsoluteExpiresAt) return;
  const deadline = ownerDeadline();
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    signOut(ownerExpiryMessage());
    return;
  }
  const idleDeadlineFirst = ownerSessionExpiresAt < ownerAbsoluteExpiresAt;
  ownerSessionWarningText.textContent = idleDeadlineFirst
    ? 'Your Owner page is nearing its inactivity limit. Use the page to stay signed in.'
    : 'Your seven-day sign-in limit is ending. Sign in again when it ends.';
  ownerStaySignedIn.hidden = !idleDeadlineFirst;
  ownerSessionWarning.hidden = remaining > OWNER_IDLE_WARNING_MS;
  if (remaining > OWNER_IDLE_WARNING_MS) {
    ownerWarningTimer = window.setTimeout(() => {
      ownerSessionWarning.hidden = false;
    }, remaining - OWNER_IDLE_WARNING_MS);
  }
  ownerIdleTimer = window.setTimeout(expireOwnerIdleSession, remaining);
}

function expireOwnerIdleSession() {
  if (Date.now() < ownerDeadline()) {
    scheduleOwnerIdleTimers();
  } else if (ownerActivityPromise || ownerActivityTimer !== undefined) {
    ownerIdleTimer = window.setTimeout(expireOwnerIdleSession, 1_000);
  } else {
    signOut(ownerExpiryMessage());
  }
}

function clearPersistedOwnerSession() {
  try {
    window.sessionStorage.removeItem(OWNER_SESSION_STORAGE_KEY);
    window.sessionStorage.removeItem(LEGACY_OWNER_SESSION_STORAGE_KEY);
  } catch {
    // An unavailable storage boundary is equivalent to having no restorable session.
  }
}

function validPersistedOwnerSession(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'absoluteExpiresAt,idleExpiresAt,refreshToken' ||
      typeof value.refreshToken !== 'string' || value.refreshToken.length < 12 ||
      value.refreshToken.length > 4_096 ||
      !Number.isInteger(value.idleExpiresAt) ||
      !Number.isInteger(value.absoluteExpiresAt) ||
      Math.min(value.idleExpiresAt, value.absoluteExpiresAt) <= Date.now() ||
      value.idleExpiresAt > Date.now() + OWNER_IDLE_LIFETIME_MS + 60_000 ||
      value.absoluteExpiresAt > Date.now() + OWNER_ABSOLUTE_LIFETIME_MS + 60_000) {
    return undefined;
  }
  return {
    absoluteExpiresAt: value.absoluteExpiresAt,
    idleExpiresAt: value.idleExpiresAt,
    refreshToken: value.refreshToken,
  };
}

function readPersistedOwnerSession() {
  try {
    window.sessionStorage.removeItem(LEGACY_OWNER_SESSION_STORAGE_KEY);
    const stored = window.sessionStorage.getItem(OWNER_SESSION_STORAGE_KEY);
    if (!stored || stored.length > 4_512) return undefined;
    const session = validPersistedOwnerSession(JSON.parse(stored));
    if (!session) clearPersistedOwnerSession();
    return session;
  } catch {
    clearPersistedOwnerSession();
    return undefined;
  }
}

function persistOwnerSession() {
  if (!refreshToken || !ownerSessionExpiresAt || !ownerAbsoluteExpiresAt) {
    throw new Error('signed_out');
  }
  window.sessionStorage.setItem(
    OWNER_SESSION_STORAGE_KEY,
    JSON.stringify({
      absoluteExpiresAt: ownerAbsoluteExpiresAt,
      idleExpiresAt: ownerSessionExpiresAt,
      refreshToken,
    }),
  );
  window.sessionStorage.removeItem(LEGACY_OWNER_SESSION_STORAGE_KEY);
}

function validOwnerMutationRequestId(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function validKemerbetAgentProfileReason(value) {
  return typeof value === 'string' &&
    ['initial_configuration', 'agent_rotation', 'security_recovery', 'owner_correction']
      .includes(value);
}

function readPendingKemerbetAgentProfileRequest() {
  if (pendingKemerbetAgentProfileRequest) return pendingKemerbetAgentProfileRequest;
  try {
    const stored = window.sessionStorage.getItem(KEMERBET_AGENT_PROFILE_REQUEST_STORAGE_KEY);
    if (!stored || stored.length > 256) {
      window.sessionStorage.removeItem(KEMERBET_AGENT_PROFILE_REQUEST_STORAGE_KEY);
      return undefined;
    }
    const value = JSON.parse(stored);
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).sort().join(',') !== 'configurationReason,requestId' ||
        !validOwnerMutationRequestId(value.requestId) ||
        !validKemerbetAgentProfileReason(value.configurationReason)) {
      window.sessionStorage.removeItem(KEMERBET_AGENT_PROFILE_REQUEST_STORAGE_KEY);
      return undefined;
    }
    pendingKemerbetAgentProfileRequest = Object.freeze({
      configurationReason: value.configurationReason,
      requestId: value.requestId,
    });
    return pendingKemerbetAgentProfileRequest;
  } catch {
    try {
      window.sessionStorage.removeItem(KEMERBET_AGENT_PROFILE_REQUEST_STORAGE_KEY);
    } catch {
      // Storage is unavailable; there is no usable persisted request to reconcile.
    }
    return undefined;
  }
}

function persistPendingKemerbetAgentProfileRequest(request) {
  if (!request || !validOwnerMutationRequestId(request.requestId) ||
      !validKemerbetAgentProfileReason(request.configurationReason)) {
    throw new Error('invalid_request');
  }
  pendingKemerbetAgentProfileRequest = Object.freeze({
    configurationReason: request.configurationReason,
    requestId: request.requestId,
  });
  try {
    window.sessionStorage.setItem(
      KEMERBET_AGENT_PROFILE_REQUEST_STORAGE_KEY,
      JSON.stringify(pendingKemerbetAgentProfileRequest),
    );
  } catch {
    // The in-memory request and original reason still prevent a blind retry in this tab.
  }
}

function clearPendingKemerbetAgentProfileRequest() {
  pendingKemerbetAgentProfileRequest = undefined;
  try {
    window.sessionStorage.removeItem(KEMERBET_AGENT_PROFILE_REQUEST_STORAGE_KEY);
  } catch {
    // The in-memory request is already cleared after an authoritative response.
  }
}

function resolvePendingKemerbetAgentProfileRequestForRecoveryLane(announceMismatch = false) {
  const pendingRequest = readPendingKemerbetAgentProfileRequest();
  if (!pendingRequest || !kemerbetRecoveryLaneKnown) return pendingRequest;
  const pendingSecurityRecovery = pendingRequest.configurationReason === 'security_recovery';
  const securityRecoveryProfileLaneOpen = kemerbetSecurityRecoveryRequired &&
    !kemerbetRecheckSpentFailedTerminal &&
    !kemerbetSecurityRecoveryCohortRequired &&
    !kemerbetSecurityRecoveryInProgress;
  const compatible = pendingSecurityRecovery
    ? securityRecoveryProfileLaneOpen
    : !kemerbetSecurityRecoveryRequired;
  if (compatible) return pendingRequest;

  clearPendingKemerbetAgentProfileRequest();
  kemerbetAgentProfileConfirmation.checked = false;
  if (announceMismatch) {
    if (!pendingSecurityRecovery) {
      setNotice(
        'A pending ordinary no-money profile request no longer matches the authoritative security-recovery lane and was cleared from this tab. Check the security-recovery approval before continuing. No request was sent and no money moved.',
      );
    } else if (kemerbetSecurityRecoveryRequired) {
      setNotice(
        'A pending security-recovery profile request no longer matches the advanced recovery lifecycle and was cleared from this tab. Follow the current recovery status before continuing. No request was sent and no money moved.',
      );
    } else {
      setNotice(
        'A pending security-recovery profile request no longer matches the authoritative ordinary profile lane and was cleared from this tab. Check the current profile approval before continuing. No request was sent and no money moved.',
      );
    }
  }
  return undefined;
}

function readPendingKemerbetReadinessRequestId() {
  if (pendingKemerbetReadinessCohortRequestId) {
    return pendingKemerbetReadinessCohortRequestId;
  }
  try {
    const stored = window.sessionStorage.getItem(KEMERBET_READINESS_REQUEST_STORAGE_KEY);
    if (!validOwnerMutationRequestId(stored)) {
      window.sessionStorage.removeItem(KEMERBET_READINESS_REQUEST_STORAGE_KEY);
      return undefined;
    }
    pendingKemerbetReadinessCohortRequestId = stored;
    return stored;
  } catch {
    return undefined;
  }
}

function persistPendingKemerbetReadinessRequestId(requestId) {
  if (!validOwnerMutationRequestId(requestId)) throw new Error('invalid_request_id');
  pendingKemerbetReadinessCohortRequestId = requestId;
  try {
    window.sessionStorage.setItem(KEMERBET_READINESS_REQUEST_STORAGE_KEY, requestId);
  } catch {
    // The in-memory request ID still prevents a blind retry in this tab.
  }
}

function clearPendingKemerbetReadinessRequestId() {
  pendingKemerbetReadinessCohortRequestId = undefined;
  try {
    window.sessionStorage.removeItem(KEMERBET_READINESS_REQUEST_STORAGE_KEY);
  } catch {
    // The in-memory value is already cleared after a terminal response.
  }
}

function readPendingTelebirrDevicePairingRequestId() {
  if (pendingTelebirrDevicePairingRequestId) return pendingTelebirrDevicePairingRequestId;
  try {
    const stored = window.sessionStorage.getItem(TELEBIRR_DEVICE_PAIRING_REQUEST_STORAGE_KEY);
    if (!validOwnerMutationRequestId(stored)) {
      window.sessionStorage.removeItem(TELEBIRR_DEVICE_PAIRING_REQUEST_STORAGE_KEY);
      return undefined;
    }
    pendingTelebirrDevicePairingRequestId = stored;
    return stored;
  } catch {
    return undefined;
  }
}

function persistPendingTelebirrDevicePairingRequestId(requestId) {
  if (!validOwnerMutationRequestId(requestId)) throw new Error('invalid_request_id');
  pendingTelebirrDevicePairingRequestId = requestId;
  try {
    window.sessionStorage.setItem(TELEBIRR_DEVICE_PAIRING_REQUEST_STORAGE_KEY, requestId);
  } catch {
    // The in-memory request ID still prevents a blind retry in this tab.
  }
}

function clearPendingTelebirrDevicePairingRequestId() {
  pendingTelebirrDevicePairingRequestId = undefined;
  try {
    window.sessionStorage.removeItem(TELEBIRR_DEVICE_PAIRING_REQUEST_STORAGE_KEY);
  } catch {
    // The in-memory value is already cleared after a terminal response.
  }
}

function readPendingCompanionDevicePairingRequestId() {
  if (pendingCompanionDevicePairingRequestId) return pendingCompanionDevicePairingRequestId;
  try {
    const stored = window.sessionStorage.getItem(COMPANION_DEVICE_PAIRING_REQUEST_STORAGE_KEY);
    if (!validOwnerMutationRequestId(stored)) {
      window.sessionStorage.removeItem(COMPANION_DEVICE_PAIRING_REQUEST_STORAGE_KEY);
      return undefined;
    }
    pendingCompanionDevicePairingRequestId = stored;
    return stored;
  } catch {
    return undefined;
  }
}

function persistPendingCompanionDevicePairingRequestId(requestId) {
  if (!validOwnerMutationRequestId(requestId)) throw new Error('invalid_request_id');
  pendingCompanionDevicePairingRequestId = requestId;
  try {
    window.sessionStorage.setItem(COMPANION_DEVICE_PAIRING_REQUEST_STORAGE_KEY, requestId);
  } catch {
    // The in-memory request ID still prevents a blind retry in this tab.
  }
}

function clearPendingCompanionDevicePairingRequestId() {
  pendingCompanionDevicePairingRequestId = undefined;
  try {
    window.sessionStorage.removeItem(COMPANION_DEVICE_PAIRING_REQUEST_STORAGE_KEY);
  } catch {
    // The in-memory value is already cleared after a terminal response.
  }
}

function readPendingCompanionLookupRequestId() {
  if (pendingCompanionLookupRequestId) return pendingCompanionLookupRequestId;
  try {
    const stored = window.sessionStorage.getItem(COMPANION_LOOKUP_REQUEST_STORAGE_KEY);
    if (!validOwnerMutationRequestId(stored)) {
      window.sessionStorage.removeItem(COMPANION_LOOKUP_REQUEST_STORAGE_KEY);
      return undefined;
    }
    pendingCompanionLookupRequestId = stored;
    return stored;
  } catch {
    return undefined;
  }
}

function persistPendingCompanionLookupRequestId(requestId) {
  if (!validOwnerMutationRequestId(requestId)) throw new Error('invalid_request_id');
  pendingCompanionLookupRequestId = requestId;
  try {
    window.sessionStorage.setItem(COMPANION_LOOKUP_REQUEST_STORAGE_KEY, requestId);
  } catch {
    // The in-memory request ID still prevents a blind retry in this tab.
  }
}

function clearPendingCompanionLookupRequestId() {
  pendingCompanionLookupRequestId = undefined;
  try {
    window.sessionStorage.removeItem(COMPANION_LOOKUP_REQUEST_STORAGE_KEY);
  } catch {
    // The in-memory value is already cleared after an authoritative response.
  }
}

function signOut(message = 'Signed out.') {
  ownerAuthGeneration += 1;
  clearOwnerRefreshTimer();
  clearOwnerIdleTimers();
  if (ownerActivityTimer !== undefined) window.clearTimeout(ownerActivityTimer);
  ownerActivityTimer = undefined;
  window.clearTimeout(systemOverviewPollTimer);
  systemOverviewPollTimer = undefined;
  clearPersistedOwnerSession();
  accessToken = undefined;
  refreshToken = undefined;
  ownerAuthConfig = undefined;
  ownerSessionExpiresAt = undefined;
  ownerAbsoluteExpiresAt = undefined;
  accessTokenRefreshAt = undefined;
  ownerRefreshPromise = undefined;
  ownerActivityPromise = undefined;
  ownerActivityPending = false;
  ownerLastActivityRequestAt = 0;
  kemerbetRecoveryLaneKnown = false;
  kemerbetSecurityRecoveryRequired = false;
  kemerbetRecheckSpentFailedTerminal = false;
  kemerbetSecurityRecoveryCohortRequired = false;
  kemerbetSecurityRecoveryInProgress = false;
  kemerbetSecurityRecoverySessionAllowed = false;
  ownerSessionStatus.textContent = '';
  passwordInput.value = '';
  clearPlayerRequests();
  clearAssociationCandidates();
  clearPlayerEligibility();
  clearKemerbetReadinessCohort();
  clearReceivers();
  clearPaymentMethods();
  clearSupportContact();
  clearKemerbetSignin();
  clearWithdrawalContact();
  clearPlatformPlay();
  clearKemerbetAgentProfiles();
  clearCompanionDevicePairingPackage();
  companionDevicePairingConfirmation.checked = false;
  companionDevicePairingStatus.textContent = 'Sign in to check pairing readiness.';
  companionDevicePairingButton.disabled = true;
  clearCompanionLookup();
  clearCompanionConnection();
  companionLookupConfirmation.checked = false;
  companionLookupStatus.textContent = 'Sign in to check lookup readiness.';
  companionLookupButton.disabled = true;
  clearPilot();
  routinePhonePairingBusy = false;
  routinePhoneProofBusy = false;
  clearRoutinePhoneChallenge();
  routinePhoneChallengeConfirmation.checked = false;
  routinePhoneEnrollmentStatus.textContent = '';
  routineReceiptBusy = false;
  routineReceiptConfirmation.checked = false;
  clearRoutineReceipt();
  routinePhonesBusy = false;
  clearRoutinePhones();
  clearExecutionReadiness();
  clearExecutionApprovals();
  clearDepositIntake();
  clearReceiverChangeReviews();
  receiverSmsOldLoadGeneration += 1;
  receiverSmsOldList.replaceChildren();
  receiverSmsOldBadge.hidden = true;
  receiverSmsOldBadge.textContent = '';
  receiverSmsOldStatus.textContent = 'Sign in to load submitted payments.';
  manualPaymentOffset = 0;
  cbeBankSubmittedOffset = 0;
  submittedPaymentShown = 0;
  onewinPaymentReviewsLoadGeneration += 1;
  onewinPaymentReviewsOffset = 0;
  onewinPaymentReviewsList.replaceChildren();
  onewinPaymentReviewsStatus.textContent = '';
  onewinPaymentReviewsMore.hidden = true;
  onewinPaymentReviews.hidden = true;
  receiverSmsInboxOffset = 0;
  receiverSmsInboxLoadGeneration += 1;
  receiverSmsInboxProviderFilter.value = 'all';
  receiverSmsInboxStatusFilter.value = 'all';
  receiverSmsInboxAppliedFilters = {
    provider: 'all', status: 'all',
  };
  receiverSmsInboxList.replaceChildren();
  receiverSmsInboxStatus.textContent = 'Sign in to load received payments.';
  receiverSmsInboxMore.hidden = true;
  businessMetricsLoadGeneration += 1;
  latestBusinessMetrics = undefined;
  selectedBusinessPeriod = 'today';
  businessMetricsFacts.replaceChildren();
  businessMetricsManual.textContent = '';
  businessMetricsStatus.textContent = 'Sign in to load activity.';
  ownerUsersLoadGeneration += 1;
  ownerUsersOffset = 0;
  ownerUsersAppliedSearch = null;
  ownerUsersSearch.value = '';
  ownerUsersList.replaceChildren();
  ownerUsersMore.hidden = true;
  ownerUsersStatus.textContent = 'Open Users to load the directory.';
  ownerReferralsLoadGeneration += 1;
  ownerReferralHistoryLoadGeneration += 1;
  ownerReferralHistoryCursor = null;
  ownerReferralsFilter.value = 'pending';
  ownerReferralsMore.hidden = true;
  ownerReferralsFacts.replaceChildren();
  ownerReferralsList.replaceChildren();
  ownerReferralsReward.value = '';
  ownerReferralsEnabled = null;
  ownerReferralsToggle.disabled = true;
  ownerReferralsToggle.textContent = 'Loading referral status…';
  ownerReferralsStatus.textContent = 'Open Referrals to load requests.';
  systemOverviewLoadGeneration += 1;
  latestSystemOverview = undefined;
  systemOverviewCompanion.textContent = 'Sign in to check.';
  systemOverviewKemerbetSession.textContent = 'Sign in to check.';
  systemOverviewTelebirrPhone.textContent = 'Sign in to check.';
  systemOverviewCbePhone.textContent = 'Sign in to check.';
  systemOverviewQueuedSms.textContent = 'Sign in to check.';
  latestDeviceHealth = null;
  latestHomeDepositAvailability = null;
  systemOverviewFacts.replaceChildren();
  systemOverviewAlerts.replaceChildren();
  systemOverviewPauses.textContent = '';
  systemOverviewAttention.textContent = 'Sign in to check work that needs attention.';
  systemOverviewStatus.textContent = 'Sign in to load system status.';
  manualPaymentMore.hidden = true;
  manualReceiverAccounts = [];
  cbeBankManualBusy = false;
  cbeBankManualSubmit.disabled = false;
  cbeBankManualRefresh.disabled = false;
  cbeBankManualForm.reset();
  setCbeBankManualHistoryOpen(false);
  cbeBankManualList.replaceChildren();
  cbeBankManualStatus.textContent = 'Sign in to load manual CBE Bank credits.';
  showOwnerView('home');
  ownerPanel.hidden = true;
  loginPanel.hidden = false;
  setNotice(message);
}

function isSignedOutError(error) {
  return error instanceof Error && error.message === 'signed_out';
}

function validOwnerAuthSession(value) {
  // Supabase still issues 12-character legacy refresh tokens for projects that
  // have not migrated to its newer encoded-token format. Treat this value as
  // opaque and enforce only the minimum accepted by Supabase Auth plus a cap.
  if (!value || typeof value !== 'object' ||
      typeof value.access_token !== 'string' || value.access_token.length < 20 ||
      typeof value.refresh_token !== 'string' || value.refresh_token.length < 12 ||
      value.refresh_token.length > 4_096 ||
      !Number.isInteger(value.expires_in) || value.expires_in < 60 || value.expires_in > 86_400) {
    return undefined;
  }
  return {
    accessToken: value.access_token,
    expiresInSeconds: value.expires_in,
    refreshToken: value.refresh_token,
  };
}

async function loadOwnerAuthConfig() {
  const response = await deadlineFetch(
    '/owner/config.json',
    { cache: 'no-store', credentials: 'omit' },
    OWNER_API_REQUEST_TIMEOUT_MS,
  );
  if (!response.ok) throw new Error('config');
  const config = await response.json();
  if (config.deploymentTarget !== 'production' ||
      config.supabaseUrl !== expectedSupabaseUrls.production ||
      typeof config.companionDevicePairingConfigured !== 'boolean' ||
      typeof config.telebirrDevicePairingConfigured !== 'boolean' ||
      typeof config.publishableKey !== 'string' ||
      !/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(config.publishableKey)) {
    throw new Error('config');
  }
  return config;
}

function applyAuthoritativeOwnerBrowserSession(value) {
  const session = value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === 'absoluteExpiresAt,idleExpiresAt'
    ? value : undefined;
  const idleExpiresAt = Date.parse(session?.idleExpiresAt);
  const absoluteExpiresAt = Date.parse(session?.absoluteExpiresAt);
  if (!Number.isFinite(idleExpiresAt) || !Number.isFinite(absoluteExpiresAt) ||
      Math.min(idleExpiresAt, absoluteExpiresAt) <= Date.now() ||
      idleExpiresAt > Date.now() + OWNER_IDLE_LIFETIME_MS + 60_000 ||
      absoluteExpiresAt > Date.now() + OWNER_ABSOLUTE_LIFETIME_MS + 60_000) {
    throw ownerTransportNetworkError();
  }
  ownerSessionExpiresAt = idleExpiresAt;
  ownerAbsoluteExpiresAt = absoluteExpiresAt;
  renderOwnerSessionStatus();
  persistOwnerSession();
  scheduleOwnerRefresh();
  scheduleOwnerIdleTimers();
}

async function requestOwnerBrowserSession(action) {
  if (action === 'touch') await ensureFreshOwnerAccessToken();
  if (!accessToken) throw new Error('signed_out');
  const generation = ownerAuthGeneration;
  const request = await beginDeadlineFetch(
    '/v1/owner/browser-session',
    {
      method: action === 'check' ? 'GET' : 'POST',
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        authorization: 'Bearer ' + accessToken,
        ...(action === 'check' ? {} : { 'content-type': 'application/json' }),
      },
      ...(action === 'check' ? {} : { body: JSON.stringify({ action }) }),
      referrerPolicy: 'no-referrer',
    },
    OWNER_API_REQUEST_TIMEOUT_MS,
  );
  try {
    if (generation !== ownerAuthGeneration) throw new Error('signed_out');
    if (request.response.status === 401 || request.response.status === 403) {
      signOut('Your Owner session ended. Sign in again to continue.');
      throw new Error('signed_out');
    }
    if (!request.response.ok) throw ownerTransportNetworkError();
    const response = deadlineBoundResponse(request.response, request.deadline);
    const payload = await response.json();
    if (generation !== ownerAuthGeneration) throw new Error('signed_out');
    applyAuthoritativeOwnerBrowserSession(payload?.session);
  } finally {
    request.deadline.finish();
  }
}

function recordOwnerActivity() {
  if (!accessToken || document.hidden || ownerPanel.hidden) return;
  if (Date.now() >= ownerDeadline()) {
    signOut(ownerExpiryMessage());
    return;
  }
  if (ownerActivityPromise) {
    ownerActivityPending = true;
    return;
  }
  if (ownerActivityTimer !== undefined) return;
  const remainingThrottle = OWNER_ACTIVITY_THROTTLE_MS -
    (Date.now() - ownerLastActivityRequestAt);
  if (remainingThrottle > 0 && ownerDeadline() - Date.now() > remainingThrottle + 1_000) {
    ownerActivityTimer = window.setTimeout(() => {
      ownerActivityTimer = undefined;
      recordOwnerActivity();
    }, remainingThrottle);
    return;
  }
  ownerLastActivityRequestAt = Date.now();
  const activity = requestOwnerBrowserSession('touch')
    .catch((error) => {
      if (!isSignedOutError(error)) {
        setNotice('Owner activity could not be saved. Check your connection and try again.');
      }
    })
    .finally(() => {
      if (ownerActivityPromise === activity) ownerActivityPromise = undefined;
      if (ownerActivityPending && accessToken && !ownerPanel.hidden) {
        ownerActivityPending = false;
        recordOwnerActivity();
      }
    });
  ownerActivityPromise = activity;
}

function scheduleOwnerRefresh() {
  clearOwnerRefreshTimer();
  if (!accessTokenRefreshAt || !ownerSessionExpiresAt || !ownerAbsoluteExpiresAt) return;
  const nextAt = Math.min(accessTokenRefreshAt, ownerDeadline());
  const delay = Math.max(1_000, nextAt - Date.now());
  ownerRefreshTimer = window.setTimeout(
    () => void refreshOwnerSession().catch(() => undefined),
    delay,
  );
}

function scheduleOwnerRefreshRetry() {
  clearOwnerRefreshTimer();
  if (!refreshToken || !ownerSessionExpiresAt || !ownerAbsoluteExpiresAt ||
      Date.now() >= ownerDeadline()) return;
  ownerRefreshTimer = window.setTimeout(
    () => void (async () => {
      try {
        if (!accessToken || !accessTokenRefreshAt || Date.now() >= accessTokenRefreshAt) {
          await refreshOwnerSession();
        }
          if (!loginPanel.hidden && accessToken) {
            await requestOwnerBrowserSession('check');
            await loadOwnerDashboardAfterAuthentication(
              'Owner session restored after a temporary connection failure.',
            );
          }
      } catch (error) {
        if (!isSignedOutError(error) && refreshToken && Date.now() < ownerDeadline()) {
          scheduleOwnerRefreshRetry();
        }
      }
    })(),
    OWNER_REFRESH_RETRY_DELAY_MS,
  );
}

function applyOwnerAuthSession(session, resetLifetime) {
  const parsed = validOwnerAuthSession(session);
  if (!parsed) throw new Error('signed_out');
  const currentTime = Date.now();
  if (resetLifetime) {
    ownerSessionExpiresAt = currentTime + OWNER_IDLE_LIFETIME_MS;
    ownerAbsoluteExpiresAt = currentTime + OWNER_ABSOLUTE_LIFETIME_MS;
  }
  if (!ownerSessionExpiresAt || !ownerAbsoluteExpiresAt ||
      currentTime >= ownerDeadline()) throw new Error('signed_out');
  accessToken = parsed.accessToken;
  refreshToken = parsed.refreshToken;
  accessTokenRefreshAt = Math.min(
    currentTime + parsed.expiresInSeconds * 1_000 - ACCESS_TOKEN_REFRESH_MARGIN_MS,
    ownerDeadline(),
  );
  renderOwnerSessionStatus();
  persistOwnerSession();
  scheduleOwnerRefresh();
  scheduleOwnerIdleTimers();
}

async function refreshOwnerSession() {
  if (ownerRefreshPromise) return ownerRefreshPromise;
  const generation = ownerAuthGeneration;
  ownerRefreshPromise = (async () => {
    if (!refreshToken || !ownerAuthConfig || !ownerSessionExpiresAt ||
        !ownerAbsoluteExpiresAt || Date.now() >= ownerDeadline()) {
      signOut(ownerExpiryMessage());
      throw new Error('signed_out');
    }
    const request = await beginDeadlineFetch(
      ownerAuthConfig.supabaseUrl + '/auth/v1/token?grant_type=refresh_token',
      {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        headers: { apikey: ownerAuthConfig.publishableKey, 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
        referrerPolicy: 'no-referrer',
      },
      OWNER_TOKEN_REQUEST_TIMEOUT_MS,
    );
    if (generation !== ownerAuthGeneration) {
      request.deadline.finish();
      throw new Error('signed_out');
    }
    if ([400, 401, 403].includes(request.response.status)) {
      request.deadline.finish();
      throw new Error('owner_auth_rejected');
    }
    if (!request.response.ok) {
      request.deadline.finish();
      throw ownerTransportNetworkError();
    }
    const response = deadlineBoundResponse(request.response, request.deadline);
    applyOwnerAuthSession(await response.json(), false);
  })();
  try {
    await ownerRefreshPromise;
  } catch (error) {
    if (generation !== ownerAuthGeneration) throw new Error('signed_out');
    if (error instanceof Error &&
        (error.message === 'owner_auth_rejected' || error.message === 'signed_out')) {
      signOut('Your Owner session could not be renewed. Sign in again to continue.');
      throw new Error('signed_out');
    }
    scheduleOwnerRefreshRetry();
    throw isOwnerTransportError(error) ? error : ownerTransportNetworkError();
  } finally {
    if (generation === ownerAuthGeneration) ownerRefreshPromise = undefined;
  }
}

async function ensureFreshOwnerAccessToken() {
  if (!accessToken || !accessTokenRefreshAt || !ownerSessionExpiresAt ||
      !ownerAbsoluteExpiresAt) {
    throw new Error('signed_out');
  }
  if (Date.now() >= ownerDeadline()) {
    signOut(ownerExpiryMessage());
    throw new Error('signed_out');
  }
  if (Date.now() >= accessTokenRefreshAt) await refreshOwnerSession();
}

async function ownerRequest(path, init, timeoutMs = OWNER_API_REQUEST_TIMEOUT_MS) {
  await ensureFreshOwnerAccessToken();
  if (!accessToken) throw new Error('signed_out');
  const request = await beginDeadlineFetch(
    path,
    {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      headers: { ...init.headers, authorization: 'Bearer ' + accessToken },
      referrerPolicy: 'no-referrer',
    },
    timeoutMs,
  );
  if (request.response.status === 401 || request.response.status === 403) {
    request.deadline.finish();
    signOut('Your session is unavailable or is not an active Owner.');
    throw new Error('signed_out');
  }
  if (request.response.status === 409) {
    const failure = await request.deadline
      .run(() => request.response.clone().json())
      .catch(() => undefined);
    if (failure && typeof failure === 'object' && !Array.isArray(failure) &&
        Object.keys(failure).join(',') === 'error' &&
        failure.error === 'kemerbet_security_recovery_required') {
      invalidateKemerbetLifecycleApplications();
      kemerbetRecoveryLaneKnown = false;
      kemerbetSecurityRecoveryRequired = true;
      kemerbetSecurityRecoveryCohortRequired = false;
      kemerbetSecurityRecoveryInProgress = false;
      kemerbetSecurityRecoverySessionAllowed = false;
      kemerbetSessionReconnectNeeded = true;
      applyKemerbetQuarantineMutationBoundary();
      scheduleKemerbetSessionPoll();
    }
  }
  if (request.response.status === 204) request.deadline.finish();
  return deadlineBoundResponse(request.response, request.deadline);
}

function validPlayerRequest(value) {
  if (!value || typeof value !== 'object') return undefined;
  const requestId = typeof value.requestId === 'string' ? value.requestId : undefined;
  const playerId = typeof value.playerId === 'string' ? value.playerId : undefined;
  const status = value.status;
  if (!requestId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
      value.platformCode !== 'kemerbet' || !playerId || !/^[^\\s\\u0000-\\u001f\\u007f]{1,64}$/.test(playerId) ||
      (status !== 'pending_validation' && status !== 'review_required') ||
      typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))) return undefined;
  return { createdAt: value.createdAt, playerId, requestId, status };
}

async function recordPlayerReview(requestId, decision) {
  if (!requireOrdinaryKemerbetMutation()) return;
  if ((decision === 'exists' || decision === 'not_found') &&
      !window.confirm('Confirm that you manually checked this exact Player ID on KemerBet. This records existence only and does not prove ownership.')) return;
  setNotice('Recording Player ID review\u2026');
  try {
    const response = await ownerRequest('/v1/owner/player-registration-requests/' + encodeURIComponent(requestId) + '/review', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
    if (!response.ok) throw new Error('review');
    setNotice('Player ID review recorded. Ownership and deposits remain disabled.');
    await loadOwnerPlayerQueues();
  } catch (error) {
    if (!isSignedOutError(error)) setNotice('Player ID review failed. Refresh before trying again.');
  }
}

function validAssociationCandidate(value) {
  if (!value || typeof value !== 'object') return undefined;
  const requestId = typeof value.requestId === 'string' ? value.requestId : undefined;
  const playerId = typeof value.playerId === 'string' ? value.playerId : undefined;
  if (!requestId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
      value.platformCode !== 'kemerbet' || !playerId || !/^[^\\s\\u0000-\\u001f\\u007f]{1,64}$/.test(playerId) ||
      typeof value.reviewedAt !== 'string' || !Number.isFinite(Date.parse(value.reviewedAt))) return undefined;
  return { playerId, requestId, reviewedAt: value.reviewedAt };
}

function validPlayerEligibility(value) {
  if (!value || typeof value !== 'object') return undefined;
  const playerAccountId = typeof value.playerAccountId === 'string' ? value.playerAccountId : undefined;
  const playerId = typeof value.playerId === 'string' ? value.playerId : undefined;
  const decisionAbsent = value.decision === undefined && value.decisionId === undefined &&
    value.decisionVersion === undefined && value.reasonCode === undefined && value.decidedAt === undefined;
  const decisionPresent = (value.decision === 'eligible' || value.decision === 'revoked') &&
    typeof value.decisionId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.decisionId) &&
    Number.isSafeInteger(value.decisionVersion) && value.decisionVersion > 0 &&
    value.reasonCode === (value.decision === 'eligible' ? 'financial_eligibility_approved' : 'financial_eligibility_revoked') &&
    typeof value.decidedAt === 'string' && Number.isFinite(Date.parse(value.decidedAt));
  if (!playerAccountId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(playerAccountId) ||
      value.platformCode !== 'kemerbet' || !playerId || !/^[^\\s\\u0000-\\u001f\\u007f]{1,64}$/.test(playerId) ||
      !['active', 'inactive', 'blocked', 'archived'].includes(value.playerStatus) ||
      !['unverified', 'valid', 'invalid', 'review_required'].includes(value.validationStatus) ||
      !(decisionAbsent || decisionPresent)) return undefined;
  return { decidedAt: value.decidedAt, decision: value.decision, decisionVersion: value.decisionVersion,
    playerAccountId, playerId, playerStatus: value.playerStatus, validationStatus: value.validationStatus };
}

function validReceiver(value) {
  if (!value || typeof value !== 'object') return undefined;
  const providerCode = value.providerCode;
  const expectedDisplay = providerCode === 'cbe_birr' ? 'CBE Birr' :
    providerCode === 'telebirr' ? 'TeleBirr' :
    providerCode === 'cbe_bank' ? 'CBE Bank' : undefined;
  const currentMask = typeof value.accountReferenceMasked === 'string' &&
    /^\\*{3}[0-9]{4}$/.test(value.accountReferenceMasked);
  const retiredLegacyMask = typeof value.accountReferenceMasked === 'string' &&
    (/^\\*{4}[0-9]{4}$/.test(value.accountReferenceMasked) ||
      value.accountReferenceMasked === '****TEST') &&
    value.receiverStatus === 'inactive' && value.protectedReference === false;
  if (!expectedDisplay || value.providerDisplayName !== expectedDisplay ||
      typeof value.receiverRevisionId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.receiverRevisionId) ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      typeof value.accountHolderName !== 'string' ||
      !/^[^\\s\\u0000-\\u001f\\u007f](?:[^\\u0000-\\u001f\\u007f]{0,158}[^\\s\\u0000-\\u001f\\u007f])?$/.test(value.accountHolderName) ||
      (value.customerDisplayName !== undefined &&
        (typeof value.customerDisplayName !== 'string' ||
          !/^[^\\s\\u0000-\\u001f\\u007f](?:[^\\u0000-\\u001f\\u007f]{0,158}[^\\s\\u0000-\\u001f\\u007f])?$/.test(value.customerDisplayName))) ||
      (!currentMask && !retiredLegacyMask) ||
      (value.accountReference !== undefined &&
        (typeof value.accountReference !== 'string' ||
          !(providerCode === 'cbe_birr'
            ? /^251[0-9]{9}$/.test(value.accountReference) ||
              (value.receiverStatus === 'inactive' && /^[0-9]{9}$/.test(value.accountReference))
            : providerCode === 'cbe_bank'
              ? /^1000[0-9]{9}$/.test(value.accountReference)
            : /^[0-9]{9,24}$/.test(value.accountReference)) ||
          !value.accountReference.endsWith(value.accountReferenceMasked.slice(-4)))) ||
      (value.receiverStatus !== 'active' && value.receiverStatus !== 'inactive') ||
      typeof value.activeFrom !== 'string' || !Number.isFinite(Date.parse(value.activeFrom)) ||
      typeof value.protectedReference !== 'boolean' ||
      (value.protectedReference &&
        !['initial_configuration', 'account_rotation', 'provider_incident_recovery', 'owner_correction',
          'protection_upgrade'].includes(value.rotationReason)) ||
      (value.rotationReason === 'protection_upgrade' && providerCode !== 'cbe_birr') ||
      (!value.protectedReference && value.rotationReason !== undefined) ||
      (value.receiverStatus === 'active' && value.retiredAt !== undefined) ||
      (value.receiverStatus === 'inactive' &&
        (typeof value.retiredAt !== 'string' || !Number.isFinite(Date.parse(value.retiredAt))))) return undefined;
  return { accountHolderName: value.accountHolderName,
    customerDisplayName: value.customerDisplayName,
    accountReferenceMasked: value.accountReferenceMasked,
    accountReference: value.accountReference,
    activeFrom: value.activeFrom, providerCode, providerDisplayName: expectedDisplay,
    receiverRevisionId: value.receiverRevisionId, receiverStatus: value.receiverStatus,
    protectedReference: value.protectedReference, retiredAt: value.retiredAt,
    revision: value.revision, rotationReason: value.rotationReason };
}

function setReceiverFeedback(message) {
  receiverFeedback.textContent = message;
  receiverFeedback.hidden = !message;
}

function updateCbeUpgradeAvailability() {
  if (!cbeUpgradeForm) return;
  cbeUpgradeSubmit.disabled = !eligibleCbeUpgradeReceiver || !ordinaryKemerbetMutationAllowed() ||
    cbeUpgradeForm.dataset.ownerBusy === 'true';
}

function selectCbeUpgradeReceiver(receivers) {
  if (!cbeUpgradeForm) return;
  const active = receivers.filter((receiver) =>
    receiver.providerCode === 'cbe_birr' && receiver.receiverStatus === 'active');
  eligibleCbeUpgradeReceiver = active.length === 1 && active[0].protectedReference &&
    active[0].rotationReason !== 'protection_upgrade' &&
    !receivers.some((receiver) =>
      receiver.providerCode === 'cbe_birr' && receiver.rotationReason === 'protection_upgrade')
    ? active[0] : undefined;
  cbeUpgradeForm.hidden = !eligibleCbeUpgradeReceiver;
  cbeUpgradeStatus.textContent = eligibleCbeUpgradeReceiver
    ? 'Active CBE Birr revision ' + eligibleCbeUpgradeReceiver.revision + ' for ' +
      eligibleCbeUpgradeReceiver.accountHolderName + ' ending ' +
      eligibleCbeUpgradeReceiver.accountReferenceMasked.slice(-4) +
      '. Enter that same full phone. TeleBirr may remain live; CBE Birr stays disabled.'
    : 'No eligible v1 CBE Birr receiver is available for a one-time protection upgrade.';
  updateCbeUpgradeAvailability();
}

function effectiveReceiverCustomerName(receiver) {
  if (receiver.customerDisplayName) return receiver.customerDisplayName;
  return receiver.providerCode === 'cbe_bank' &&
    receiver.accountHolderName === 'Bizuayehu Alemayehu Asefa'
    ? 'Bizuayehu Alemayehu' : receiver.accountHolderName;
}

function updateReceiverDisplayNameEditor() {
  const providerCode = receiverForm.elements.providerCode.value;
  const activeReceiver = loadedReceiverHistoryReady ? loadedReceiverHistory.find((receiver) =>
    receiver.providerCode === providerCode && receiver.receiverStatus === 'active') : undefined;
  const editable = Boolean(activeReceiver) && receiverDisplayNameForm.dataset.ownerBusy !== 'true';
  receiverCustomerName.value = activeReceiver ? effectiveReceiverCustomerName(activeReceiver) : '';
  receiverCustomerName.disabled = !editable;
  receiverDisplayNameSubmit.disabled = !editable;
  receiverDisplayNameStatus.textContent = !loadedReceiverHistoryReady
    ? 'Receiving details are unavailable. Select Refresh above to load the current bot name.'
    : activeReceiver
      ? 'New bot deposit instructions use this name. Saving it does not change the official receiver name.'
      : 'Add an active receiver for this method before setting its bot name.';
}

function renderReceivers(receivers) {
  receiverList.replaceChildren();
  if (receivers.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No protected receiver revisions are configured yet.';
    receiverList.append(empty);
    return;
  }
  for (const receiver of receivers) {
    const card = document.createElement('article');
    card.className = 'request-card';
    const title = document.createElement('h3');
    title.textContent = receiver.providerDisplayName + ' · ' + receiver.accountHolderName;
    const facts = document.createElement('p');
    facts.className = 'request-meta';
    facts.textContent = 'Revision ' + receiver.revision + ' · ' + receiver.receiverStatus +
      ' · ' + (receiver.accountReference || receiver.accountReferenceMasked) + ' · ' +
      (receiver.protectedReference ? receiver.rotationReason : 'legacy protection') +
      ' · active from ' + new Date(receiver.activeFrom).toLocaleString() +
      (receiver.retiredAt ? ' · retired ' + new Date(receiver.retiredAt).toLocaleString() : '');
    const botName = document.createElement('p');
    botName.className = 'request-meta';
    botName.textContent = 'Bot name: ' + effectiveReceiverCustomerName(receiver);
    card.append(title, facts, botName);
    receiverList.append(card);
  }
}

const paymentMethodReadinessText = Object.freeze({
  ready: 'Ready',
  provider_unavailable: 'Provider unavailable',
  receiver_missing: 'Add a receiver first',
  receiver_not_protected: 'CBE Birr receiver needs protected receipt lookup',
  payments_paused: 'System payments are paused',
  sms_route_paused: 'SMS checking is paused',
  verification_paused: 'CBE Birr verification is paused',
  credit_worker_offline: 'Credit worker has not checked in',
  credit_worker_paused: 'Credit worker is paused for review',
  phone_not_paired: 'TeleBirr phone needs pairing',
  new_receiver_sms_not_seen: 'Waiting for payment SMS on the new receiver',
});

function validPaymentMethod(value) {
  if (!value || typeof value !== 'object' ||
    !['telebirr','cbe_birr','cbe_bank'].includes(value.providerCode) ||
    typeof value.ownerEnabled !== 'boolean' ||
    !Object.hasOwn(paymentMethodReadinessText, value.readiness) ||
    (value.receiverName !== null && typeof value.receiverName !== 'string') ||
    (value.receiverMasked !== null &&
      (typeof value.receiverMasked !== 'string' || !/^\\*{3}[0-9]{4}$/.test(value.receiverMasked))) ||
    (value.receiverReference !== undefined && value.receiverReference !== null &&
      (typeof value.receiverReference !== 'string' ||
        !(value.providerCode === 'cbe_birr'
          ? /^251[0-9]{9}$/.test(value.receiverReference)
          : value.providerCode === 'cbe_bank'
            ? /^1000[0-9]{9}$/.test(value.receiverReference)
          : /^[0-9]{9,24}$/.test(value.receiverReference)) ||
        !value.receiverReference.endsWith(value.receiverMasked?.slice(-4) || ''))) ||
    !Number.isSafeInteger(value.pendingJobs) || value.pendingJobs < 0 ||
    !Number.isSafeInteger(value.fencedAttempts) || value.fencedAttempts < 0 ||
    typeof value.changedAt !== 'string' || !Number.isFinite(Date.parse(value.changedAt)))
    return undefined;
  return value;
}

/** Play configuration is platform-keyed even when a new deposit adapter is not yet available. */
function validPlatformPlayCatalog(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join() !== 'methods,platforms,version' ||
      value.version !== 1 || !Array.isArray(value.platforms) ||
      !Array.isArray(value.methods) ||
      value.platforms.length < 1 || value.platforms.length > 32 ||
      value.methods.length > 32) return undefined;
  const seen = new Set();
  for (const platform of value.platforms) {
    if (!platform || typeof platform !== 'object' || Array.isArray(platform) ||
        Object.keys(platform).sort().join() !== 'available,code,displayName' ||
        typeof platform.code !== 'string' || !/^[a-z0-9_]{1,48}$/.test(platform.code) ||
        typeof platform.displayName !== 'string' || !platform.displayName.trim() ||
        platform.displayName.length > 80 || typeof platform.available !== 'boolean' ||
        seen.has(platform.code)) return undefined;
    seen.add(platform.code);
  }
  return seen.has('kemerbet') ? value.platforms : undefined;
}

async function loadPlatformPlayCatalog() {
  try {
    const response = await deadlineFetch('/v1/public/deposit-catalog', {
      method: 'GET', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    }, 1500);
    const payload = await response.json();
    return response.ok && validPlatformPlayCatalog(payload) ? payload : undefined;
  } catch {
    return undefined;
  }
}

function validPublicDepositCatalog(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join() !== 'methods,platforms,version' ||
      value.version !== 1 || !Array.isArray(value.platforms) ||
      !Array.isArray(value.methods) ||
      value.platforms.length < 1 || value.platforms.length > 32 ||
      value.methods.length < 2 || value.methods.length > 32)
    return undefined;
  const seenPlatforms = new Set();
  let availableCreditPlatform = false;
  for (const platform of value.platforms) {
    if (!platform || typeof platform !== 'object' || Array.isArray(platform) ||
        Object.keys(platform).sort().join() !== 'available,code,displayName' ||
        typeof platform.code !== 'string' || !/^[a-z0-9_]{1,48}$/.test(platform.code) ||
        typeof platform.displayName !== 'string' || !platform.displayName.trim() ||
        platform.displayName.length > 80 || typeof platform.available !== 'boolean' ||
        seenPlatforms.has(platform.code) ||
        (!['kemerbet', 'onewin'].includes(platform.code) && platform.available))
      return undefined;
    seenPlatforms.add(platform.code);
    if (platform.available) availableCreditPlatform = true;
  }
  if (!seenPlatforms.has('kemerbet')) return undefined;
  const seenMethods = new Set();
  for (const method of value.methods) {
    if (!method || typeof method !== 'object' || Array.isArray(method) ||
        Object.keys(method).sort().join() !== 'accepting,code,displayName,implemented' ||
        typeof method.code !== 'string' || !/^[a-z0-9_]{1,48}$/.test(method.code) ||
        typeof method.displayName !== 'string' || !method.displayName.trim() ||
        method.displayName.length > 80 || typeof method.accepting !== 'boolean' ||
        typeof method.implemented !== 'boolean' || seenMethods.has(method.code) ||
        (!['telebirr', 'cbe_birr', 'cbe_bank'].includes(method.code) &&
          (method.implemented || method.accepting)) ||
        (method.accepting && (!method.implemented || !availableCreditPlatform)))
      return undefined;
    seenMethods.add(method.code);
  }
  if (!seenMethods.has('telebirr') || !seenMethods.has('cbe_birr')) return undefined;
  return value;
}

async function loadPublicDepositCatalog() {
  try {
    const response = await deadlineFetch('/v1/public/deposit-catalog', {
      method: 'GET', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    }, 1500);
    const payload = await response.json();
    return response.ok ? validPublicDepositCatalog(payload) : undefined;
  } catch {
    return undefined;
  }
}

function validDepositAvailability(value) {
  return value && typeof value === 'object' &&
    typeof value.enabled === 'boolean' &&
    typeof value.changedAt === 'string' && Number.isFinite(Date.parse(value.changedAt));
}

const kemerbetRouteReadiness = {
  ready: 'Ready',
  catalog_unavailable: 'KemerBet deposit catalog unavailable',
};

function validKemerbetRouteControl(value) {
  return value && typeof value === 'object' &&
    Object.keys(value).sort().join(',') === 'changedAt,enabled,readinessCode' &&
    typeof value.enabled === 'boolean' &&
    typeof value.changedAt === 'string' &&
    /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/.test(value.changedAt) &&
    Number.isFinite(Date.parse(value.changedAt)) &&
    Object.hasOwn(kemerbetRouteReadiness,value.readinessCode);
}

function renderKemerbetRouteControl(value) {
  kemerbetRouteControl = value;
  kemerbetRouteCard.hidden = false;
  kemerbetRouteStatus.className = value.enabled && value.readinessCode === 'ready'
    ? 'status-ok' : 'request-meta';
  kemerbetRouteStatus.textContent = value.enabled
    ? value.readinessCode === 'ready'
      ? 'On — KemerBet is available. Each payment method also needs to be On and ready.'
      : 'On, but unavailable — ' + kemerbetRouteReadiness[value.readinessCode] + '.'
    : 'Off — KemerBet customer actions and new deposits are paused. Existing claims, reviews, and notices remain available.' +
      (value.readinessCode === 'ready' ? '' :
        ' Cannot turn on: ' + kemerbetRouteReadiness[value.readinessCode] + '.');
  kemerbetRouteToggle.textContent = value.enabled ? 'Turn off KemerBet' : 'Turn on KemerBet';
  kemerbetRouteToggle.disabled = kemerbetRouteBusy ||
    (!value.enabled && value.readinessCode !== 'ready');
}

async function loadKemerbetRouteControl() {
  if (!accessToken) return;
  const generation = ownerAuthGeneration;
  kemerbetRouteRefresh.disabled = true;
  kemerbetRouteToggle.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-route-control', {
      method: 'GET', headers: {},
    });
    if (!response.ok) throw new Error('kemerbet_route');
    const payload = await response.json();
    if (!payload || Object.keys(payload).join(',') !== 'control' ||
        !validKemerbetRouteControl(payload.control)) throw new Error('kemerbet_route');
    if (generation !== ownerAuthGeneration || !accessToken) return;
    renderKemerbetRouteControl(payload.control);
  } catch (error) {
    if (generation === ownerAuthGeneration && !isSignedOutError(error)) {
      kemerbetRouteControl = null;
      kemerbetRouteCard.hidden = false;
      kemerbetRouteStatus.textContent = 'KemerBet status is unavailable. Refresh before making a change.';
      kemerbetRouteToggle.disabled = true;
    }
  } finally {
    if (generation === ownerAuthGeneration) kemerbetRouteRefresh.disabled = false;
  }
}

async function setKemerbetRouteControl() {
  const previous = kemerbetRouteControl;
  if (!accessToken || !previous || kemerbetRouteBusy || kemerbetRouteToggle.disabled ||
      (!previous.enabled && previous.readinessCode !== 'ready')) return;
  const enabled = !previous.enabled;
  if (!window.confirm(enabled
      ? 'Turn on KemerBet customer actions and new deposits? Payment methods keep their own On/Off settings.'
      : 'Turn off KemerBet customer actions and new deposits? Paid cases remain in Owner review. Already fenced credits finish or need reconciliation. Payment methods keep their own settings.')) return;
  kemerbetRouteBusy = true;
  kemerbetRouteToggle.disabled = true;
  kemerbetRouteStatus.textContent = enabled ? 'Checking KemerBet readiness…' : 'Pausing new KemerBet deposits…';
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-route-control', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-kemerbet-route-v1',
        'x-idempotency-key': requestId,
      },
      body: JSON.stringify({ confirmation: 'owner_confirmed_kemerbet_route_control',
        enabled, expectedChangedAt: previous.changedAt, requestId }),
    });
    const payload = await response.json();
    if (!response.ok || !payload || payload.enabled !== enabled)
      throw new Error(response.status === 409 ? 'kemerbet_route_conflict' : 'kemerbet_route');
    await loadKemerbetRouteControl();
    setNotice(enabled ? 'KemerBet platform is on.' :
      'KemerBet platform is off. Existing paid cases and Owner reviews remain open.');
  } catch (error) {
    if (!isSignedOutError(error)) {
      await loadKemerbetRouteControl();
      setNotice(error?.message === 'kemerbet_route_conflict'
        ? 'KemerBet readiness or status changed. Review the refreshed state before trying again.'
        : 'The KemerBet platform change could not be confirmed. Check its current state before trying again.');
    }
  } finally {
    kemerbetRouteBusy = false;
    if (kemerbetRouteControl) renderKemerbetRouteControl(kemerbetRouteControl);
  }
}

const onewinRouteReadiness = {
  ready: 'Ready',
  catalog_unavailable: '1win deposit catalog unavailable',
  owner_unavailable: '1win Owner review unavailable',
  policy_unavailable: '1win deposit policy unavailable',
  source_unavailable: 'payment source unavailable',
  credit_unavailable: '1win credit worker unavailable',
  outcome_unavailable: 'customer outcome delivery unavailable',
  receiver_unavailable: 'receiving account unavailable',
};

function validOnewinRouteControl(value) {
  return value && typeof value === 'object' &&
    Object.keys(value).sort().join(',') === 'changedAt,enabled,readinessCode' &&
    typeof value.enabled === 'boolean' &&
    typeof value.changedAt === 'string' &&
    /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/.test(value.changedAt) &&
    Number.isFinite(Date.parse(value.changedAt)) &&
    Object.hasOwn(onewinRouteReadiness,value.readinessCode);
}

function renderOnewinRouteControl(value) {
  onewinRouteControl = value;
  onewinRouteCard.hidden = false;
  onewinRouteStatus.className = value.enabled && value.readinessCode === 'ready'
    ? 'status-ok' : 'request-meta';
  onewinRouteStatus.textContent = value.enabled
    ? value.readinessCode === 'ready'
      ? 'On — 1win is available. Each payment method also needs to be On and ready.'
      : 'On, but unavailable — ' + onewinRouteReadiness[value.readinessCode] + '.'
    : 'Off — 1win customer actions and new deposits are paused. Existing claims, reviews, and notices remain available.' +
      (value.readinessCode === 'ready' ? '' :
        ' Cannot turn on: ' + onewinRouteReadiness[value.readinessCode] + '.');
  onewinRouteToggle.textContent = value.enabled ? 'Turn off 1win' : 'Turn on 1win';
  onewinRouteToggle.disabled = onewinRouteBusy ||
    (!value.enabled && value.readinessCode !== 'ready');
}

async function loadOnewinRouteControl() {
  if (!accessToken) return;
  const generation = ownerAuthGeneration;
  onewinRouteRefresh.disabled = true;
  onewinRouteToggle.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/onewin-route-control', {
      method: 'GET', headers: {},
    });
    if (!response.ok) throw new Error('onewin_route');
    const payload = await response.json();
    if (!payload || Object.keys(payload).join(',') !== 'control' ||
        !validOnewinRouteControl(payload.control)) throw new Error('onewin_route');
    if (generation !== ownerAuthGeneration || !accessToken) return;
    renderOnewinRouteControl(payload.control);
  } catch (error) {
    if (generation === ownerAuthGeneration && !isSignedOutError(error)) {
      onewinRouteControl = null;
      onewinRouteCard.hidden = false;
      onewinRouteStatus.textContent = '1win status is unavailable. Refresh before making a change.';
      onewinRouteToggle.disabled = true;
    }
  } finally {
    if (generation === ownerAuthGeneration) onewinRouteRefresh.disabled = false;
  }
}

async function setOnewinRouteControl() {
  const previous = onewinRouteControl;
  if (!accessToken || !previous || onewinRouteBusy || onewinRouteToggle.disabled ||
      (!previous.enabled && previous.readinessCode !== 'ready')) return;
  const enabled = !previous.enabled;
  if (!window.confirm(enabled
      ? 'Turn on 1win customer actions and new deposits? Payment methods keep their own On/Off settings.'
      : 'Turn off 1win customer actions and new deposits? Paid cases remain in Owner review. Already fenced credits finish or need reconciliation. Payment methods keep their own settings.')) return;
  onewinRouteBusy = true;
  onewinRouteToggle.disabled = true;
  onewinRouteStatus.textContent = enabled ? 'Checking 1win readiness…' : 'Pausing new 1win deposits…';
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/onewin-route-control', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-onewin-route-v1',
        'x-idempotency-key': requestId,
      },
      body: JSON.stringify({ confirmation: 'owner_confirmed_onewin_route_control',
        enabled, expectedChangedAt: previous.changedAt, requestId }),
    });
    const payload = await response.json();
    if (!response.ok || !payload || payload.enabled !== enabled)
      throw new Error(response.status === 409 ? 'onewin_route_conflict' : 'onewin_route');
    await loadOnewinRouteControl();
    setNotice(enabled ? '1win platform is on.' :
      '1win platform is off. Existing claims and Owner reviews remain open.');
  } catch (error) {
    if (!isSignedOutError(error)) {
      await loadOnewinRouteControl();
      setNotice(error?.message === 'onewin_route_conflict'
        ? '1win readiness or status changed. Review the refreshed state before trying again.'
        : 'The 1win platform change could not be confirmed. Check its current state before trying again.');
    }
  } finally {
    onewinRouteBusy = false;
    if (onewinRouteControl) renderOnewinRouteControl(onewinRouteControl);
  }
}

function catalogMethodReady(catalog, providerCode) {
  if (!catalog) return true;
  return catalog.platforms.some((platform) =>
    ['kemerbet', 'onewin'].includes(platform.code) && platform.available) &&
    catalog.methods.some((method) => method.code === providerCode && method.implemented);
}

function methodCanAcceptNewSubmissions(method) {
  return method.readiness === 'ready' ||
    (['telebirr', 'cbe_birr'].includes(method.providerCode) &&
      method.readiness === 'new_receiver_sms_not_seen');
}

function methodAcceptsNewSubmissions(method) {
  return method.ownerEnabled && methodCanAcceptNewSubmissions(method);
}

function renderDepositAvailability(value, methods, catalog) {
  depositAvailability = value;
  const unavailable = methods.filter((method) =>
    !methodAcceptsNewSubmissions(method) ||
    !catalogMethodReady(catalog, method.providerCode));
  depositAvailabilityStatus.className = value.enabled && unavailable.length === 0
    ? 'status-ok' : 'request-meta';
  depositAvailabilityStatus.textContent = !value.enabled
    ? 'Off — new deposits are paused. Unfinished payments are held for Owner review. Individually Off methods stay Off when deposits resume.'
    : unavailable.length === 0
      ? 'On — ' + methods.map((method) =>
          catalog?.methods.find((entry) => entry.code === method.providerCode)?.displayName ||
          (method.providerCode === 'cbe_birr' ? 'CBE Birr' :
            method.providerCode === 'cbe_bank' ? 'CBE Bank' : 'TeleBirr')).join(' and ') +
          ' accept new deposits.'
      : 'On — ' + (methods.length - unavailable.length) + ' of ' + methods.length +
        ' methods accept new deposits. Check the method cards below.';
  depositAvailabilityToggle.textContent = value.enabled ? 'Pause all deposits' : 'Resume deposits';
  depositAvailabilityToggle.disabled = false;
}

function renderPaymentMethods(methods, catalog) {
  paymentMethodsList.replaceChildren();
  for (const method of methods) {
    const card = document.createElement('article');
    card.className = 'request-card payment-method-card';
    const title = document.createElement('h3');
    const label = catalog?.methods.find((entry) => entry.code === method.providerCode)
      ?.displayName || (method.providerCode === 'cbe_birr' ? 'CBE Birr' :
        method.providerCode === 'cbe_bank' ? 'CBE Bank' : 'TeleBirr');
    title.textContent = label;
    const status = document.createElement('p');
    const registryReady = catalogMethodReady(catalog, method.providerCode);
    status.className = depositAvailability?.enabled && methodAcceptsNewSubmissions(method) &&
      registryReady
      ? 'status-ok' : 'request-meta';
    status.textContent = !depositAvailability?.enabled
      ? 'New deposits paused for all methods'
      : !registryReady
      ? 'Unavailable — credit platform or payment adapter is not active'
      : method.ownerEnabled && method.readiness === 'ready'
      ? 'On — accepting deposits'
      : method.ownerEnabled && method.readiness === 'new_receiver_sms_not_seen' &&
          ['telebirr', 'cbe_birr'].includes(method.providerCode)
        ? 'On — new receiver shown; submissions held for Owner review until signed SMS verification'
      : method.ownerEnabled
        ? 'Unavailable — ' + paymentMethodReadinessText[method.readiness]
        : 'Off — new deposits and automatic credits paused' +
          (method.readiness === 'ready' ? '' : ' · ' + paymentMethodReadinessText[method.readiness]);
    const receiver = document.createElement('p');
    receiver.className = 'request-meta';
    receiver.textContent = method.receiverName
      ? method.receiverName + ' · ' + (method.receiverReference || method.receiverMasked)
      : 'No receiver configured';
    const pending = document.createElement('p');
    pending.className = 'request-meta';
    pending.textContent = method.pendingJobs + ' open credit jobs · ' +
      method.fencedAttempts + ' final-step or unresolved credits';
    const controls = document.createElement('div');
    controls.className = 'request-actions';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = method.ownerEnabled ? 'Turn off' : 'Turn on';
    toggle.disabled = !method.ownerEnabled &&
      (!methodCanAcceptNewSubmissions(method) || !registryReady);
    toggle.addEventListener('click', () => void setPaymentMethod(method, !method.ownerEnabled));
    const change = document.createElement('button');
    change.type = 'button';
    change.className = 'secondary';
    change.textContent = 'Edit receiving details';
    change.addEventListener('click', () => {
      receiverForm.elements.providerCode.value = method.providerCode;
      updateReceiverAccountReferenceFormat();
      document.querySelector('#receiver-title').scrollIntoView?.({ behavior: 'smooth' });
      receiverForm.elements.accountHolderName.focus();
    });
    controls.append(toggle, change);
    card.append(title, status, receiver, pending, controls);
    paymentMethodsList.append(card);
  }
}

async function loadPaymentMethods() {
  paymentMethodsRefresh.disabled = true;
  depositAvailabilityToggle.disabled = true;
  try {
    const [response, availabilityResponse, catalog] = await Promise.all([
      ownerRequest('/v1/owner/payment-methods', { method: 'GET', headers: {} }),
      ownerRequest('/v1/owner/deposit-availability', { method: 'GET', headers: {} }),
      loadPublicDepositCatalog(),
    ]);
    if (!response.ok || !availabilityResponse.ok) throw new Error('payment_methods');
    const [payload, availabilityPayload] = await Promise.all([
      response.json(), availabilityResponse.json(),
    ]);
    if (!payload || !Array.isArray(payload.methods) ||
        payload.methods.length < 2 || payload.methods.length > 3)
      throw new Error('payment_methods');
    if (!availabilityPayload || !validDepositAvailability(availabilityPayload.availability))
      throw new Error('deposit_availability');
    const methods = payload.methods.map(validPaymentMethod);
    if (methods.some((method) => !method) ||
      new Set(methods.map((method) => method.providerCode)).size !== methods.length ||
      !methods.some((method) => method.providerCode === 'telebirr') ||
      !methods.some((method) => method.providerCode === 'cbe_birr'))
      throw new Error('payment_methods');
    renderDepositAvailability(availabilityPayload.availability, methods, catalog);
    renderPaymentMethods(methods, catalog);
    paymentMethodsFeedback.textContent = 'Updated just now.';
  } catch (error) {
    depositAvailability = null;
    depositAvailabilityStatus.textContent = 'Deposit status unavailable. Refresh before making a change.';
    depositAvailabilityToggle.disabled = true;
    paymentMethodsList.replaceChildren();
    if (!isSignedOutError(error))
      paymentMethodsFeedback.textContent = 'Payment method status is unavailable. Refresh before making a change.';
  } finally {
    paymentMethodsRefresh.disabled = false;
  }
}

async function setDepositAvailability() {
  if (!depositAvailability || depositAvailabilityToggle.disabled) return;
  const enabled = !depositAvailability.enabled;
  const requestId = crypto.randomUUID();
  depositAvailabilityToggle.disabled = true;
  depositAvailabilityStatus.textContent = enabled
    ? 'Checking methods and resuming deposits; individually Off methods stay Off…'
    : 'Pausing new deposits…';
  try {
    const response = await ownerRequest('/v1/owner/deposit-availability', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-deposit-availability-v1',
        'x-idempotency-key': requestId,
      },
      body: JSON.stringify({
        confirmation: 'owner_confirmed_deposit_availability', enabled, requestId,
      }),
    });
    if (!response.ok) {
      await loadPaymentMethods();
      depositAvailabilityStatus.textContent = response.status === 409
        ? 'Could not resume: an enabled method is not ready. Check the details below.'
        : 'The change could not be confirmed. Refresh and try again.';
      return;
    }
    await loadPaymentMethods();
    await loadKemerbetRouteControl();
    await loadSystemOverview();
  } catch (error) {
    if (!isSignedOutError(error)) {
      await loadPaymentMethods();
      depositAvailabilityStatus.textContent = 'The change could not be confirmed. Refresh and try again.';
    }
  }
}

async function setPaymentMethod(method, enabled) {
  const label = method.providerCode === 'cbe_birr' ? 'CBE Birr' :
    method.providerCode === 'cbe_bank' ? 'CBE Bank' : 'TeleBirr';
  const message = enabled
    ? method.readiness === 'new_receiver_sms_not_seen'
      ? 'Turn on ' + label + '? Show the new receiver now and hold submissions for Owner review until a signed SMS verifies it.'
      : 'Turn on ' + label + '? The current receiver and payment checks must pass.'
    : 'Turn off ' + label + ' now? New deposits and automatic Player credits will stop. Already-finalized credit steps may still finish and need review.';
  if (!window.confirm(message)) return;
  const requestId = crypto.randomUUID();
  paymentMethodsRefresh.disabled = true;
  paymentMethodsFeedback.textContent = enabled ? 'Checking ' + label + '…' : 'Pausing ' + label + '…';
  try {
    const response = await ownerRequest('/v1/owner/payment-methods', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-payment-methods-v1',
        'x-idempotency-key': requestId,
      },
      body: JSON.stringify({
        confirmation: 'owner_confirmed_payment_method_control',
        enabled, providerCode: method.providerCode, requestId,
      }),
    });
    if (!response.ok) throw new Error('payment_methods');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.methods) ||
      payload.methods.length < 2 || payload.methods.length > 3 ||
      payload.methods.map(validPaymentMethod).some((entry) => !entry) ||
      new Set(payload.methods.map((entry) => entry.providerCode)).size !== payload.methods.length)
      throw new Error('payment_methods');
    renderPaymentMethods(payload.methods);
    paymentMethodsFeedback.textContent = label + (enabled ? ' is on.' : ' is off. Existing SMS and review cases remain visible.');
    await loadSystemOverview();
  } catch (error) {
    if (!isSignedOutError(error)) {
      const failureMessage = enabled
        ? label + ' could not be enabled. Check the readiness message and refresh.'
        : 'The pause could not be confirmed. Refresh the status before trying again.';
      await loadPaymentMethods();
      paymentMethodsFeedback.textContent = failureMessage;
    }
  } finally {
    paymentMethodsRefresh.disabled = false;
  }
}

async function loadReceivers() {
  receiverRefreshButton.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/receiver-accounts', { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('receivers');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.receivers) || payload.receivers.length > 100) throw new Error('receivers');
    const receivers = payload.receivers.map(validReceiver);
    if (receivers.some((receiver) => !receiver)) throw new Error('receivers');
    loadedReceiverHistory = receivers;
    loadedReceiverHistoryReady = true;
    renderReceivers(receivers);
    updateReceiverAccountReferenceFormat();
    selectCbeUpgradeReceiver(receivers);
    const activeCount = receivers.filter((receiver) => receiver.receiverStatus === 'active').length;
    setReceiverFeedback('Receiving-account history refreshed. ' + activeCount +
      (activeCount === 1 ? ' active receiving account.' : ' active receiving accounts.'));
  } catch (error) {
    receiverList.replaceChildren();
    loadedReceiverHistory = [];
    loadedReceiverHistoryReady = false;
    receiverAccountReference.value = '';
    receiverForm.elements.accountHolderName.value = '';
    updateReceiverDisplayNameEditor();
    eligibleCbeUpgradeReceiver = undefined;
    if (cbeUpgradeForm) {
      cbeUpgradeStatus.textContent = 'Receiving-account history is unavailable. Refresh before upgrading.';
      updateCbeUpgradeAvailability();
    }
    if (!isSignedOutError(error)) {
      const message = 'Receiver-account history is unavailable. Do not save another revision until it can be checked.';
      setReceiverFeedback(message);
      setNotice(message);
    }
  } finally {
    receiverRefreshButton.disabled = false;
  }
}

function receiverMutationHeaders(requestId) {
  return {
    'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'owner-receiver-rotation-v1',
    'x-idempotency-key': requestId,
  };
}

function updateReceiverAccountReferenceFormat() {
  const providerCode = receiverForm.elements.providerCode.value;
  const cbeBirr = providerCode === 'cbe_birr';
  const cbeBank = providerCode === 'cbe_bank';
  const activeReceiver = loadedReceiverHistory.find((receiver) =>
    receiver.providerCode === providerCode && receiver.receiverStatus === 'active');
  receiverForm.elements.rotationReason.value = loadedReceiverHistory.some((receiver) =>
    receiver.providerCode === receiverForm.elements.providerCode.value &&
    receiver.receiverStatus === 'active') ? 'account_rotation' : 'initial_configuration';
  receiverAccountReferenceLabel.textContent = cbeBirr
    ? 'CBE Birr receiving phone (251 + nine digits)'
    : cbeBank ? 'CBE Bank receiving account (13 digits beginning 1000)'
      : 'TeleBirr receiving number (digits only)';
  receiverConfirmationText.textContent = cbeBank
    ? 'I checked the official CBE Bank receiver name and full account number. I understand that payments to the previous account will be held for Owner review.'
    : 'I checked the official receiver name and complete number. The paired phone is configured for the new receiver; submissions will be held for Owner review until its signed SMS check passes.';
  receiverAccountReference.pattern = cbeBirr ? '251[0-9]{9}' :
    cbeBank ? '1000[0-9]{9}' : '[0-9]{9,24}';
  receiverAccountReference.minLength = cbeBirr || cbeBank ? (cbeBirr ? 12 : 13) : 9;
  receiverAccountReference.maxLength = cbeBirr || cbeBank ? (cbeBirr ? 12 : 13) : 24;
  receiverForm.elements.accountHolderName.value = activeReceiver?.accountHolderName || '';
  receiverAccountReference.value = activeReceiver?.accountReference || '';
  updateReceiverDisplayNameEditor();
  receiverConfirmation.checked = false;
}

async function rotateReceiver() {
  if (!requireOrdinaryKemerbetMutation()) return;
  if (!loadedReceiverHistoryReady) {
    setReceiverFeedback('Refresh receiving-account history before saving a change.');
    return;
  }
  const providerCode = receiverForm.elements.providerCode.value;
  const accountHolderName = receiverForm.elements.accountHolderName.value;
  const accountReference = receiverForm.elements.accountReference.value;
  const rotationReason = loadedReceiverHistory.some((receiver) =>
    receiver.providerCode === providerCode && receiver.receiverStatus === 'active')
    ? 'account_rotation' : 'initial_configuration';
  const validReference = providerCode === 'cbe_birr'
    ? /^251[0-9]{9}$/.test(accountReference)
    : providerCode === 'cbe_bank' ? /^1000[0-9]{9}$/.test(accountReference)
      : providerCode === 'telebirr' && /^[0-9]{9,24}$/.test(accountReference);
  if (!receiverConfirmation.checked || !validReference) {
    setReceiverFeedback(providerCode === 'cbe_birr'
      ? 'Enter the full CBE Birr receiving phone: 251 followed by nine digits.'
      : providerCode === 'cbe_bank'
        ? 'Enter the full 13-digit CBE Bank receiving account beginning 1000.'
      : 'Check the TeleBirr receiving number and confirmation.');
    return;
  }
  if (!window.confirm(
    'Create a new active ' + (providerCode === 'cbe_birr' ? 'CBE Birr' :
      providerCode === 'cbe_bank' ? 'CBE Bank' : 'TeleBirr') +
    ' receiver revision for ' + accountHolderName + ' ending ' + accountReference.slice(-4) +
    '? The previous active revision will be retired and cannot be reactivated.',
  )) return;
  const requestId = crypto.randomUUID();
  setBusy(receiverForm, true);
  setReceiverFeedback('Protecting and saving the receiver account…');
  setNotice('Protecting and rotating the receiver account…');
  try {
    const response = await ownerRequest('/v1/owner/receiver-accounts/rotate', {
      method: 'POST',
      headers: receiverMutationHeaders(requestId),
      body: JSON.stringify({ accountHolderName, accountReference,
        confirmation: 'owner_confirmed_receiver_rotation', providerCode, requestId, rotationReason }),
    });
    receiverAccountReference.value = '';
    if (response.status !== 201) throw new Error('receiver_rotation');
    const payload = await response.json();
    const receiver = validReceiver(payload && payload.receiver);
    if (!receiver || !receiver.protectedReference || receiver.providerCode !== providerCode) {
      throw new Error('receiver_rotation');
    }
    receiverConfirmation.checked = false;
    const message = receiver.providerDisplayName + ' receiver revision ' + receiver.revision +
      (receiver.receiverStatus === 'active' ? ' is active.' : ' was already applied and has since been superseded.') +
      ' Check the full receiving details and payment-method status below.';
    await loadReceivers();
    await loadPaymentMethods();
    setReceiverFeedback(message);
    setNotice(message);
  } catch (error) {
    receiverAccountReference.value = '';
    if (!isSignedOutError(error)) {
      await loadReceivers();
      const message = 'The save could not be confirmed. It may already have been applied. Check the refreshed receiving-account history before saving again.';
      setReceiverFeedback(message);
      setNotice(message);
    }
  } finally {
    setBusy(receiverForm, false);
    applyKemerbetQuarantineMutationBoundary();
  }
}

async function saveReceiverCustomerDisplayName() {
  if (!requireOrdinaryKemerbetMutation() || !loadedReceiverHistoryReady) return;
  const providerCode = receiverForm.elements.providerCode.value;
  const receiver = loadedReceiverHistory.find((entry) =>
    entry.providerCode === providerCode && entry.receiverStatus === 'active');
  const customerDisplayName = receiverCustomerName.value.trim();
  if (!receiver || customerDisplayName.length < 2 || customerDisplayName.length > 160 ||
      /[\u0000-\u001f\u007f]/.test(customerDisplayName)) {
    setReceiverFeedback('Refresh the active receiver and enter a valid bot receiving name.');
    return;
  }
  if (!window.confirm('Show “' + customerDisplayName + '” on new ' +
      receiver.providerDisplayName + ' bot deposit instructions?')) return;
  const requestId = crypto.randomUUID();
  setBusy(receiverDisplayNameForm, true);
  try {
    const response = await ownerRequest('/v1/owner/receiver-accounts/display-name', {
      method: 'POST', headers: receiverMutationHeaders(requestId),
      body: JSON.stringify({ confirmation: 'owner_confirmed_receiver_display_name',
        customerDisplayName, receiverRevisionId: receiver.receiverRevisionId, requestId }),
    });
    if (!response.ok) throw new Error('receiver_display_name');
    const payload = await response.json();
    if (payload?.customerDisplayName !== customerDisplayName)
      throw new Error('receiver_display_name');
    await loadReceivers();
    setReceiverFeedback(receiver.providerDisplayName +
      ' bot name saved. New deposit requests show the updated name.');
  } catch (error) {
    if (!isSignedOutError(error)) {
      await loadReceivers();
      setReceiverFeedback('The bot name change could not be confirmed. Check the current receiver before retrying.');
    }
  } finally {
    setBusy(receiverDisplayNameForm, false);
    updateReceiverDisplayNameEditor();
    applyKemerbetQuarantineMutationBoundary();
  }
}

async function upgradeCbeBirrReceiverProtection() {
  if (!cbeUpgradeForm || !requireOrdinaryKemerbetMutation()) return;
  const receiver = eligibleCbeUpgradeReceiver;
  const phone = cbeUpgradePhone.value;
  if (!receiver || !cbeUpgradeConfirmation.checked || !/^251[0-9]{9}$/.test(phone) ||
      !phone.endsWith(receiver.accountReferenceMasked.slice(-4)) ||
      !Number.isSafeInteger(receiver.revision + 1) || receiver.revision >= 2147483647) {
    cbeUpgradeStatus.textContent = 'Enter and confirm the same full phone shown by the active CBE Birr mask.';
    return;
  }
  if (!window.confirm('Create CBE Birr protection revision ' + (receiver.revision + 1) +
      ' for ' + receiver.accountHolderName + ' ending ' + phone.slice(-4) +
      '? The previous revision will be retired. This action does not turn deposits on.')) return;
  const requestId = crypto.randomUUID();
  setBusy(cbeUpgradeForm, true);
  cbeUpgradeStatus.textContent = 'Protecting the same receiver and saving its new revision…';
  try {
    const response = await ownerRequest('/v1/owner/cbe-birr-receiver-v2/protection-upgrade', {
      method: 'POST',
      headers: receiverMutationHeaders(requestId),
      body: JSON.stringify({ accountHolderName: receiver.accountHolderName,
        accountReference: phone,
        confirmation: 'owner_confirmed_cbe_birr_same_receiver_protection_upgrade',
        expectedVersion: receiver.revision + 1, requestId }),
    });
    cbeUpgradePhone.value = '';
    cbeUpgradeConfirmation.checked = false;
    if (response.status !== 201) throw new Error('cbe_upgrade');
    const payload = await response.json();
    const saved = payload && payload.receiver;
    if (!saved || saved.lookupProtected !== true ||
        saved.receiverRevisionId !== requestId ||
        saved.revision !== receiver.revision + 1 ||
        saved.receiverStatus !== 'active' ||
        saved.rotationReason !== 'protection_upgrade' ||
        saved.accountReferenceMasked !== receiver.accountReferenceMasked ||
        typeof saved.activeFrom !== 'string' || !Number.isFinite(Date.parse(saved.activeFrom))) {
      throw new Error('cbe_upgrade');
    }
    await loadReceivers();
    const message = 'CBE Birr protection revision ' + saved.revision +
      ' was saved for the same receiver. Check payment-method status before accepting deposits.';
    cbeUpgradeStatus.textContent = message;
    setNotice(message);
  } catch (error) {
    cbeUpgradePhone.value = '';
    cbeUpgradeConfirmation.checked = false;
    if (!isSignedOutError(error)) {
      await loadReceivers();
      const message = 'The upgrade could not be confirmed. It may already have been applied. Review refreshed receiving-account history before trying again.';
      cbeUpgradeStatus.textContent = message;
      setNotice(message);
    }
  } finally {
    setBusy(cbeUpgradeForm, false);
    applyKemerbetQuarantineMutationBoundary();
  }
}

function validKemerbetAgentProfile(value) {
  if (!value || typeof value !== 'object' || value.platformCode !== 'kemerbet' ||
      typeof value.platformAgentAccountId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.platformAgentAccountId) ||
      typeof value.profileLabel !== 'string' || !/^Primary KemerBet agent revision [1-9][0-9]*$/.test(value.profileLabel) ||
      !Number.isSafeInteger(value.profileRevision) || value.profileRevision < 1 ||
      value.profileContractVersion !== 1 ||
      (value.profileStatus !== 'active' && value.profileStatus !== 'inactive') ||
      !['initial_configuration', 'agent_rotation', 'security_recovery', 'owner_correction'].includes(value.configurationReason) ||
      typeof value.configuredAt !== 'string' || !Number.isFinite(Date.parse(value.configuredAt)) ||
      (value.profileStatus === 'active' && value.retiredAt !== undefined) ||
      (value.profileStatus === 'inactive' &&
        (typeof value.retiredAt !== 'string' || !Number.isFinite(Date.parse(value.retiredAt))))) return undefined;
  return { configuredAt: value.configuredAt, configurationReason: value.configurationReason,
    platformAgentAccountId: value.platformAgentAccountId, platformCode: 'kemerbet',
    profileContractVersion: 1, profileLabel: value.profileLabel,
    profileRevision: value.profileRevision, profileStatus: value.profileStatus,
    retiredAt: value.retiredAt };
}

function renderKemerbetAgentProfiles(profiles) {
  const previousLoadState = kemerbetAgentProfileLoadState;
  const previousActiveProfileId = activeKemerbetAgentProfileId;
  activeKemerbetAgentProfileId = profiles.find((profile) => profile.profileStatus === 'active')
    ?.platformAgentAccountId;
  kemerbetAgentProfileLoadState = 'loaded';
  if (document.querySelector('#owner-nav-system').dataset.active === 'true' && accessToken)
    void loadKemerbetSignin();
  updateRoutineProcessingAvailability();
  if (!activeKemerbetAgentProfileId || previousLoadState !== 'loaded' ||
      previousActiveProfileId !== activeKemerbetAgentProfileId) {
    invalidateKemerbetLifecycleApplications();
  }
  if (!activeKemerbetAgentProfileId) {
    kemerbetRecoveryLaneKnown = true;
    kemerbetSecurityRecoveryRequired = false;
    kemerbetRecheckSpentFailedTerminal = false;
    kemerbetSecurityRecoveryCohortRequired = false;
    kemerbetSecurityRecoveryInProgress = false;
    kemerbetSecurityRecoverySessionAllowed = false;
  } else if (previousLoadState !== 'loaded' ||
      previousActiveProfileId !== activeKemerbetAgentProfileId) {
    kemerbetRecoveryLaneKnown = false;
  }
  if (previousLoadState !== 'loaded' ||
      previousActiveProfileId !== activeKemerbetAgentProfileId) {
    companionLookupConfirmation.checked = false;
  }
  if (!activeKemerbetAgentProfileId) {
    kemerbetAgentProfileReason.value = 'initial_configuration';
  } else if (kemerbetAgentProfileReason.value === 'initial_configuration') {
    kemerbetAgentProfileReason.value = 'agent_rotation';
  }
  kemerbetAgentProfileList.replaceChildren();
  if (profiles.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No Owner-prepared KemerBet agent profile exists yet.';
    kemerbetAgentProfileList.append(empty);
    kemerbetSessionStartButton.disabled = true;
    clearKemerbetSession();
    updateKemerbetAgentProfileStatus();
    updateCompanionLookupAvailability();
    return;
  }
  for (const profile of profiles) {
    const card = document.createElement('article');
    card.className = 'request-card';
    const title = document.createElement('h3');
    title.textContent = profile.profileLabel;
    const facts = document.createElement('p');
    facts.className = 'request-meta';
    facts.textContent = profile.profileStatus + ' · ' + profile.configurationReason +
      ' · prepared ' + new Date(profile.configuredAt).toLocaleString() +
      (profile.retiredAt ? ' · retired ' + new Date(profile.retiredAt).toLocaleString() : '');
    card.append(title, facts);
    kemerbetAgentProfileList.append(card);
  }
  kemerbetSessionStartButton.disabled = !privateKemerbetSessionMutationAllowed() ||
    !activeKemerbetAgentProfileId ||
    Boolean(currentKemerbetSession?.active);
  updateKemerbetAgentProfileStatus();
  updateCompanionLookupAvailability();
}

async function loadKemerbetAgentProfiles() {
  if (!accessToken || activeKemerbetAgentProfileMutationId !== undefined ||
      activeKemerbetSessionMutationId !== undefined || kemerbetInputPending ||
      kemerbetAgentProfileForm.dataset.ownerBusy === 'true' ||
      kemerbetReadinessCohortForm.dataset.ownerBusy === 'true') return;
  const profileLoad = beginKemerbetAgentProfileLoad();
  if (!profileLoad) return;
  invalidateKemerbetLifecycleApplications();
  kemerbetAgentProfileLoadState = 'loading';
  kemerbetRecoveryLaneKnown = false;
  companionLookupConfirmation.checked = false;
  kemerbetAgentRefreshButton.disabled = true;
  for (const element of kemerbetAgentProfileForm.elements) element.disabled = true;
  updateKemerbetAgentProfileStatus();
  updateCompanionLookupAvailability();
  applyKemerbetQuarantineMutationBoundary();
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-agent-profiles', { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('kemerbet_agent_profiles');
    const payload = await response.json();
    if (!currentKemerbetAgentProfileLoad(profileLoad)) return;
    if (!payload || !Array.isArray(payload.profiles) || payload.profiles.length > 100) throw new Error('kemerbet_agent_profiles');
    const profiles = payload.profiles.map(validKemerbetAgentProfile);
    if (profiles.some((profile) => !profile) ||
        profiles.filter((profile) => profile.profileStatus === 'active').length > 1) {
      throw new Error('kemerbet_agent_profiles');
    }
    renderKemerbetAgentProfiles(profiles);
    await loadKemerbetSession();
  } catch (error) {
    if (currentKemerbetAgentProfileLoad(profileLoad)) {
      clearKemerbetAgentProfiles('unavailable', false);
      if (!isSignedOutError(error)) setNotice('KemerBet agent-profile history is unavailable. Do not prepare a profile.');
    }
  } finally {
    if (finishKemerbetAgentProfileLoad(profileLoad)) {
      kemerbetAgentRefreshButton.disabled = false;
      applyKemerbetQuarantineMutationBoundary();
    }
  }
}

function validKemerbetStartup(startup, session, quarantined) {
  if (startup === undefined) return true;
  if (!startup || typeof startup !== 'object') return false;
  const stages = ['browser_launch', 'cleanup', 'preflight', 'preview_ready', 'profile',
    'provider_asset', 'provider_navigation', 'recaptcha_asset', 'recaptcha_ceremony',
    'transport_guard'];
  const failureCodes = ['cleanup_unverified', 'contract_mismatch', 'deadline_exceeded',
    'dependency_unavailable', 'forbidden_request'];
  const failed = startup.status === 'failed';
  const expectedKeys = failed
    ? ['detailsRedacted', 'failureCode', 'schemaVersion', 'stage', 'status']
    : ['detailsRedacted', 'schemaVersion', 'stage', 'status'];
  if (Object.keys(startup).sort().join('\\0') !== expectedKeys.sort().join('\\0') ||
      startup.detailsRedacted !== true || startup.schemaVersion !== 1 ||
      !stages.includes(startup.stage) ||
      !['failed', 'ready', 'starting'].includes(startup.status) ||
      (failed && !failureCodes.includes(startup.failureCode)) ||
      (!failed && startup.failureCode !== undefined)) return false;
  if (failed && (startup.stage === 'preview_ready' ||
      (startup.stage === 'cleanup') !== (startup.failureCode === 'cleanup_unverified'))) {
    return false;
  }
  if (startup.status === 'starting') {
    return session.active === true && session.phase === 'starting' &&
      startup.stage !== 'preview_ready';
  }
  if (startup.status === 'ready') {
    return session.active === true && session.phase !== 'starting' &&
      startup.stage === 'preview_ready';
  }
  return !quarantined &&
    ((session.active === false && session.phase === 'idle') ||
      (session.active === true && ['faulted', 'stopping'].includes(session.phase)));
}

function validKemerbetAuthentication(authentication, session) {
  if (authentication === undefined) return true;
  if (!authentication || typeof authentication !== 'object') return false;
  const stages = ['agents_candidate', 'credential_released', 'identity_marker',
    'identity_stability', 'identity_value', 'post_login_ready', 'post_login_reload',
    'post_login_root', 'session_guard'];
  const failureCodes = ['identity_deadline_exceeded', 'identity_unavailable',
    'transition_deadline_exceeded'];
  const failed = authentication.status === 'failed';
  const expectedKeys = failed
    ? ['detailsRedacted', 'failureCode', 'schemaVersion', 'stage', 'status']
    : ['detailsRedacted', 'schemaVersion', 'stage', 'status'];
  if (Object.keys(authentication).sort().join('\\0') !== expectedKeys.sort().join('\\0') ||
      authentication.detailsRedacted !== true || authentication.schemaVersion !== 1 ||
      !stages.includes(authentication.stage) ||
      !['failed', 'verifying'].includes(authentication.status) ||
      (failed && !failureCodes.includes(authentication.failureCode)) ||
      (!failed && authentication.failureCode !== undefined)) return false;
  if (authentication.status === 'verifying') {
    return session.active === true && session.phase === 'authenticating';
  }
  return session.active === false
    ? session.phase === 'idle'
    : ['faulted', 'stopping'].includes(session.phase);
}

function validKemerbetSession(value) {
  if (!value || typeof value !== 'object' || typeof value.active !== 'boolean' ||
      typeof value.loginRequired !== 'boolean' || typeof value.signedIn !== 'boolean' ||
      typeof value.phase !== 'string' || value.transferDisabled !== true ||
      (value.signedIn && value.loginRequired)) return undefined;
  const quarantined = value.active === false && value.quarantine !== undefined;
  const expectedKeys = value.active
    ? ['active', 'expiresAt', 'frameSequence', 'generation', 'loginRequired', 'phase', 'signedIn', 'transferDisabled']
    : quarantined
      ? ['active', 'loginRequired', 'phase', 'quarantine', 'signedIn', 'transferDisabled']
      : ['active', 'loginRequired', 'phase', 'signedIn', 'transferDisabled'];
  if (value.authentication !== undefined) expectedKeys.push('authentication');
  if (value.startup !== undefined) expectedKeys.push('startup');
  if (Object.keys(value).sort().join('\\0') !== expectedKeys.sort().join('\\0')) return undefined;
  if (!validKemerbetAuthentication(value.authentication, value)) return undefined;
  if (!validKemerbetStartup(value.startup, value, quarantined)) return undefined;
  if (!value.active) {
    if (value.loginRequired || value.signedIn || !['checkpointed', 'idle'].includes(value.phase)) {
      return undefined;
    }
    if (quarantined &&
        (!value.quarantine || typeof value.quarantine !== 'object' ||
          Object.keys(value.quarantine).sort().join('\\0') !==
            ['reasonCode', 'recoveryRequired'].join('\\0') ||
          !['browser_cleanup_unverified', 'profile_integrity_unverified',
            'recheck_authorization_spent_failed_terminal',
            'security_recovery_cohort_required', 'security_recovery_in_progress',
            'unclean_session_generation'].includes(value.quarantine.reasonCode) ||
          value.quarantine.recoveryRequired !== true || value.phase !== 'idle')) return undefined;
    return value;
  }
  if (typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt)) ||
      typeof value.generation !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.generation) ||
      !Number.isSafeInteger(value.frameSequence) || value.frameSequence < 0 ||
      !['authenticated', 'authenticating', 'faulted', 'login_required', 'starting', 'stopping'].includes(value.phase) ||
      (value.signedIn && value.phase !== 'authenticated') ||
      (value.loginRequired && value.phase !== 'login_required')) return undefined;
  return value;
}

async function drawKemerbetSessionFrame(response, generation, lifecycleObservation) {
  const responseGeneration = response.headers.get('x-fetanagent-session-generation');
  const sequenceValue = response.headers.get('x-fetanagent-frame-sequence');
  if (responseGeneration !== generation || !/^[1-9][0-9]{0,9}$/.test(sequenceValue || '')) {
    throw new Error('kemerbet_frame');
  }
  const sequence = Number(sequenceValue);
  const image = await response.arrayBuffer();
  if ((lifecycleObservation && !currentKemerbetLifecycleObservation(lifecycleObservation)) ||
      image.byteLength < 4 || image.byteLength > 2000000 ||
      currentKemerbetSession?.generation !== generation ||
      currentKemerbetSession.phase !== 'login_required') throw new Error('kemerbet_frame');
  const bitmap = await createImageBitmap(new Blob([image], { type: 'image/jpeg' }));
  try {
    if (lifecycleObservation &&
        !currentKemerbetLifecycleObservation(lifecycleObservation)) return false;
    const context = kemerbetSessionCanvas.getContext('2d');
    if (!context) throw new Error('canvas');
    context.clearRect(0, 0, kemerbetSessionCanvas.width, kemerbetSessionCanvas.height);
    context.drawImage(bitmap, 0, 0, kemerbetSessionCanvas.width, kemerbetSessionCanvas.height);
    kemerbetSessionCanvas.hidden = false;
    displayedKemerbetSessionGeneration = generation;
    displayedKemerbetFrameSequence = sequence;
  } finally {
    bitmap.close();
  }
  return true;
}

async function loadKemerbetSessionFrame(session, lifecycleObservation) {
  if (!session.active || session.phase !== 'login_required') return;
  if (lifecycleObservation &&
      !currentKemerbetLifecycleObservation(lifecycleObservation)) return false;
  const after = displayedKemerbetSessionGeneration === session.generation
    ? displayedKemerbetFrameSequence : 0;
  const response = await ownerRequest(
    '/v1/owner/kemerbet-session/frame?generation=' + encodeURIComponent(session.generation) +
      '&after=' + String(after),
    { method: 'GET', headers: {} },
  );
  if (lifecycleObservation &&
      !currentKemerbetLifecycleObservation(lifecycleObservation)) return false;
  if (response.status === 204) return true;
  if (!response.ok || response.headers.get('content-type') !== 'image/jpeg') {
    throw new Error('kemerbet_frame');
  }
  return drawKemerbetSessionFrame(response, session.generation, lifecycleObservation);
}

function scheduleKemerbetSessionPoll() {
  if (kemerbetSessionPollTimer !== undefined) window.clearTimeout(kemerbetSessionPollTimer);
  kemerbetSessionPollTimer = undefined;
  const recoveryRequired = kemerbetSecurityRecoveryRequired;
  if (!accessToken || !activeKemerbetAgentProfileId ||
      activeKemerbetAgentProfileMutationId !== undefined ||
      activeKemerbetSessionMutationId !== undefined || kemerbetInputPending ||
      (!recoveryRequired && !currentKemerbetSession?.active && !kemerbetSessionReconnectNeeded)) return;
  const baseDelay = recoveryRequired && !currentKemerbetSession?.active ? 15000 :
    currentKemerbetSession?.phase === 'authenticated' ? 30000 :
    currentKemerbetSession?.phase === 'faulted' ? 5000 : 1500;
  const delay = kemerbetSessionPollFailures === 0 ? baseDelay :
    Math.min(30000, baseDelay * (2 ** Math.min(kemerbetSessionPollFailures, 5)));
  kemerbetSessionPollTimer = window.setTimeout(() => void loadKemerbetSession(), delay);
}

function kemerbetStartupFailureMessage(startup) {
  const stages = {
    browser_launch: 'isolated browser launch',
    cleanup: 'isolated browser cleanup',
    preflight: 'startup preflight',
    preview_ready: 'preview readiness',
    profile: 'secured browser-profile preparation',
    provider_asset: 'the reviewed KemerBet bootstrap assets',
    provider_navigation: 'KemerBet login navigation',
    recaptcha_asset: 'the reviewed reCAPTCHA assets',
    recaptcha_ceremony: 'the bounded reCAPTCHA request sequence',
    transport_guard: 'network-guard installation',
  };
  const failures = {
    cleanup_unverified: 'clean browser shutdown could not be verified',
    contract_mismatch: 'the reviewed public-resource contract changed',
    deadline_exceeded: 'the bounded startup deadline expired',
    dependency_unavailable: 'a required dependency was unavailable',
    forbidden_request: 'an unreviewed request was blocked',
  };
  return 'Private KemerBet sign-in stopped during ' + stages[startup.stage] + ' because ' +
    failures[startup.failureCode] + '. Transfer, final action, and money movement remain disabled.';
}

function kemerbetAuthenticationProgressMessage(authentication) {
  const messages = {
    agents_candidate:
      'KemerBet opened the signed-in Agents candidate page. Verifying the sealed agent identity…',
    credential_released:
      'Credential input was released after submission. Waiting for the bounded post-login reload…',
    identity_marker:
      'KemerBet agent identity marker was found. Verifying the sealed identity value…',
    identity_stability:
      'KemerBet sealed agent identity is stable. Finalizing the retained session…',
    identity_value:
      'KemerBet sealed agent identity value matched. Confirming identity stability…',
    post_login_ready:
      'KemerBet completed the reviewed post-login bootstrap. Waiting for the Agents page…',
    post_login_reload:
      'KemerBet completed the post-login reload. Verifying the reviewed root transition…',
    post_login_root:
      'KemerBet reached the reviewed post-login root. Verifying the bounded read-only bootstrap…',
    session_guard:
      'KemerBet signed-in session guard passed. Verifying the sealed agent identity marker…',
  };
  return messages[authentication.stage];
}

function kemerbetAuthenticationFailureMessage(authentication) {
  const stages = {
    agents_candidate: 'the signed-in Agents candidate page',
    credential_released: 'the credential-release transition',
    identity_marker: 'sealed identity-marker verification',
    identity_stability: 'sealed identity-stability verification',
    identity_value: 'sealed identity-value verification',
    post_login_ready: 'the reviewed post-login bootstrap',
    post_login_reload: 'the post-login reload',
    post_login_root: 'the post-login root transition',
    session_guard: 'the signed-in session guard',
  };
  const failures = {
    identity_deadline_exceeded: 'the bounded sealed-identity deadline expired',
    identity_unavailable: 'the sealed agent identity could not be verified',
    transition_deadline_exceeded: 'the bounded signed-in transition deadline expired',
  };
  return 'Private KemerBet sign-in stopped during ' + stages[authentication.stage] + ' because ' +
    failures[authentication.failureCode] + '. No credential was retained. Transfer remains disabled and no money moved.';
}

async function renderKemerbetSession(
  session,
  securityRecoverySessionAllowed = false,
  lifecycleObservation,
) {
  if (lifecycleObservation &&
      !currentKemerbetLifecycleObservation(lifecycleObservation)) return false;
  const wasSignedIn = currentKemerbetSession?.signedIn === true;
  currentKemerbetSession = session;
  kemerbetSessionPollFailures = 0;
  kemerbetSessionReconnectNeeded = false;
  const recoveryRequired = session.quarantine?.recoveryRequired === true ||
    securityRecoverySessionAllowed;
  const recheckSpentFailedTerminal =
    session.quarantine?.reasonCode === 'recheck_authorization_spent_failed_terminal';
  const securityRecoveryCohortRequired =
    session.quarantine?.reasonCode === 'security_recovery_cohort_required';
  const securityRecoveryInProgress =
    session.quarantine?.reasonCode === 'security_recovery_in_progress' ||
    securityRecoverySessionAllowed;
  kemerbetRecoveryLaneKnown = true;
  kemerbetSecurityRecoveryRequired = recoveryRequired;
  kemerbetRecheckSpentFailedTerminal = recheckSpentFailedTerminal;
  kemerbetSecurityRecoveryCohortRequired = securityRecoveryCohortRequired;
  kemerbetSecurityRecoveryInProgress = securityRecoveryInProgress;
  kemerbetSecurityRecoverySessionAllowed = securityRecoverySessionAllowed;
  kemerbetSessionStartButton.disabled = !privateKemerbetSessionMutationAllowed() ||
    !activeKemerbetAgentProfileId || session.phase !== 'idle';
  kemerbetSessionStopButton.disabled = !privateKemerbetSessionMutationAllowed() ||
    !session.active || session.phase === 'stopping';
  kemerbetSessionConfirmation.disabled = !privateKemerbetSessionMutationAllowed() || session.active;
  if (session.phase !== 'login_required') clearKemerbetPendingText();
  if (!session.active) {
    kemerbetSessionCanvas.hidden = true;
    displayedKemerbetSessionGeneration = undefined;
    displayedKemerbetFrameSequence = 0;
    if (session.authentication?.status === 'failed') {
      kemerbetSessionStatus.textContent = kemerbetAuthenticationFailureMessage(
        session.authentication,
      ) + ' Check the approval box again before retrying.';
    } else if (session.startup?.status === 'failed') {
      kemerbetSessionStatus.textContent = kemerbetStartupFailureMessage(session.startup) +
        ' Check the approval box again before retrying.';
    } else if (recoveryRequired) {
      if (!securityRecoverySessionAllowed) kemerbetSessionConfirmation.checked = false;
      kemerbetSessionCanvas.tabIndex = -1;
      kemerbetAgentProfileConfirmation.checked = false;
      if (recheckSpentFailedTerminal) {
        kemerbetSessionStatus.textContent =
          'The one-use KemerBet recheck authorization was spent before a durable successful result and is terminally failed. ' +
          'It is non-retryable. Every KemerBet mutation, Amount, Transfer, final action, and money movement remains disabled.';
      } else if (securityRecoveryCohortRequired) {
        kemerbetSessionStatus.textContent =
          'The security-recovery profile is finalized. Only the exact five-Player no-transfer readiness cohort may now be prepared. ' +
          'Every other KemerBet mutation, Amount, Transfer, final action, and money movement remains disabled.';
      } else if (securityRecoveryInProgress) {
        kemerbetSessionStatus.textContent =
          'KemerBet security recovery is in progress with its exact one-use cohort already bound. ' +
          (securityRecoverySessionAllowed
            ? 'Check the approval box, then select Start private sign-in. Another cohort, Amount, Transfer, final action, and money movement remain disabled.'
            : 'Another cohort cannot be prepared. Every mutation, Amount, Transfer, final action, and money movement remains disabled.');
      } else {
        kemerbetAgentProfileReason.value = 'security_recovery';
        kemerbetSessionStatus.textContent =
          'This KemerBet browser profile is quarantined because a clean checkpoint could not be verified. ' +
          'Security recovery must retire it before another private sign-in. Start, Stop, preview input, ' +
          'Transfer, and money movement remain disabled. Status-only recovery checks continue automatically.';
      }
    } else {
      if (kemerbetAgentProfileReason.value === 'security_recovery') {
        kemerbetAgentProfileReason.value = activeKemerbetAgentProfileId
          ? 'agent_rotation'
          : 'initial_configuration';
      }
      kemerbetAgentProfileReason.disabled = false;
      kemerbetSessionCanvas.tabIndex = 0;
      kemerbetSessionStatus.textContent =
        'Private sign-in service is stopped. Check the approval box, then select Start private sign-in.';
    }
    applyKemerbetQuarantineMutationBoundary();
    scheduleKemerbetSessionPoll();
    return true;
  }
  kemerbetSessionConfirmation.disabled = true;
  kemerbetSessionCanvas.tabIndex = 0;
  if (session.phase !== 'login_required') {
    kemerbetSessionCanvas.hidden = true;
    displayedKemerbetSessionGeneration = undefined;
    displayedKemerbetFrameSequence = 0;
  }
  if (session.authentication?.status === 'failed') {
    kemerbetSessionStatus.textContent = kemerbetAuthenticationFailureMessage(
      session.authentication,
    );
  } else if (session.startup?.status === 'failed') {
    kemerbetSessionStatus.textContent = kemerbetStartupFailureMessage(session.startup);
  } else if (session.phase === 'authenticated') {
    kemerbetSessionStatus.textContent = 'KemerBet signed in and retained until ' +
      new Date(session.expiresAt).toLocaleString() +
      '. Input is locked and Transfer remains disabled.';
    if (!wasSignedIn) {
      setNotice('KemerBet sign-in complete. The authenticated session is retained and preview input is locked.');
    }
  } else if (session.phase === 'login_required') {
    const frameCurrent = await loadKemerbetSessionFrame(session, lifecycleObservation);
    if (frameCurrent === false || (lifecycleObservation &&
        !currentKemerbetLifecycleObservation(lifecycleObservation))) return false;
    kemerbetSessionStatus.textContent = 'Private KemerBet login is open until ' +
      new Date(session.expiresAt).toLocaleTimeString() + '. Click the preview, then type your password or OTP.';
  } else if (session.phase === 'authenticating') {
    kemerbetSessionStatus.textContent = session.authentication?.status === 'verifying'
      ? kemerbetAuthenticationProgressMessage(session.authentication)
      : 'KemerBet opened the signed-in candidate page. Verifying the exact sealed agent identity…';
  } else if (session.phase === 'starting') {
    kemerbetSessionStatus.textContent = 'Starting the isolated KemerBet browser. This page will reconnect automatically…';
  } else if (session.phase === 'stopping') {
    kemerbetSessionStatus.textContent = 'Closing the KemerBet browser and checkpointing its profile cleanly…';
  } else {
    kemerbetSessionStatus.textContent = 'The private browser is faulted and remains locked. Stop it before retrying.';
  }
  applyKemerbetQuarantineMutationBoundary();
  scheduleKemerbetSessionPoll();
  return true;
}

async function loadKemerbetSession(
  timeoutMs = OWNER_API_REQUEST_TIMEOUT_MS,
  reconciliationMutationId,
) {
  if (!activeKemerbetAgentProfileId || !accessToken || kemerbetInputPending ||
      activeKemerbetAgentProfileMutationId !== undefined ||
      (activeKemerbetSessionMutationId !== undefined &&
        activeKemerbetSessionMutationId !== reconciliationMutationId)) return 'stale';
  const lifecycleObservation = beginKemerbetLifecycleObservation();
  try {
    const response = await ownerRequest(
      '/v1/owner/kemerbet-session',
      { method: 'GET', headers: {} },
      timeoutMs,
    );
    if (!response.ok) throw new Error('kemerbet_session');
    const payload = await response.json();
    const session = validKemerbetSession(payload && payload.session);
    if (!session) throw new Error('kemerbet_session');
    if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return 'stale';
    const rendered = await renderKemerbetSession(
      session,
      payload.securityRecoverySessionAllowed === true,
      lifecycleObservation,
    );
    return rendered ? 'applied' : 'stale';
  } catch (error) {
    if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return 'stale';
    if (!isSignedOutError(error)) {
      kemerbetRecoveryLaneKnown = false;
      kemerbetSessionPollFailures += 1;
      kemerbetSessionReconnectNeeded = true;
      kemerbetSessionStatus.textContent = currentKemerbetSession?.active
        ? 'Connection to the private browser is temporarily unavailable. The last confirmed state is retained while reconnecting…'
        : 'Private sign-in status is temporarily unavailable. Reconnecting…';
      scheduleKemerbetSessionPoll();
    }
    applyKemerbetQuarantineMutationBoundary();
    return 'unavailable';
  }
}

function kemerbetSessionMutationHeaders(requestId) {
  return { 'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'owner-kemerbet-session-v1',
    'x-idempotency-key': requestId };
}

async function startKemerbetSession() {
  if (!requirePrivateKemerbetSessionMutation()) return;
  if (!activeKemerbetAgentProfileId) {
    const message = 'No active KemerBet agent profile is available. No private browser was started and no money moved.';
    kemerbetSessionStatus.textContent = message;
    setNotice(message);
    return;
  }
  if (!kemerbetSessionConfirmation.checked) {
    const message =
      'Check the approval box first. No private browser was started. Transfer remains disabled and no money moved.';
    kemerbetSessionStatus.textContent = message;
    setNotice(message);
    kemerbetSessionConfirmation.focus();
    return;
  }
  const mutation = beginKemerbetSessionMutation();
  if (!mutation) return;
  const { lifecycleObservation, mutationId } = mutation;
  const requestId = crypto.randomUUID();
  kemerbetSessionStartButton.disabled = true;
  const startingMessage = 'Starting the private KemerBet sign-in browser…';
  kemerbetSessionStatus.textContent = startingMessage;
  setNotice(startingMessage);
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-session/start', {
      method: 'POST', headers: kemerbetSessionMutationHeaders(requestId),
      body: JSON.stringify({ confirmation: 'owner_confirmed_private_kemerbet_sign_in', requestId }),
    });
    if (response.status !== 202) throw new Error('kemerbet_session');
    const payload = await response.json();
    const session = validKemerbetSession(payload && payload.session);
    if (!session || !session.active ||
        !['authenticated', 'authenticating', 'login_required', 'starting'].includes(session.phase)) {
      throw new Error('kemerbet_session');
    }
    if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return;
    kemerbetSessionConfirmation.checked = false;
    const rendered = await renderKemerbetSession(
      session,
      payload.securityRecoverySessionAllowed === true,
      lifecycleObservation,
    );
    if (!rendered || !currentKemerbetLifecycleObservation(lifecycleObservation)) return;
    if (session.phase === 'login_required') {
      kemerbetSessionCanvas.focus();
      setNotice('Private KemerBet sign-in is ready. Click the preview and type there only.');
    } else if (session.phase === 'authenticated') {
      setNotice('KemerBet is already signed in. The restored browser is locked and Transfer remains disabled.');
    } else {
      setNotice('Private KemerBet sign-in was accepted. The page will reconnect automatically when the browser is ready.');
    }
  } catch (error) {
    if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return;
    const reconciliation = await loadKemerbetSession(
      OWNER_RECONCILIATION_REQUEST_TIMEOUT_MS,
      mutationId,
    );
    if (reconciliation === 'stale') return;
    if (!isSignedOutError(error)) {
      if (currentKemerbetSession?.active) {
        setNotice(currentKemerbetSession.signedIn
          ? 'KemerBet is already signed in. The retained browser remains locked and Transfer is disabled.'
          : 'The private KemerBet sign-in browser is already open. Click the preview and type there only.');
        return;
      }
      if (currentKemerbetSession?.startup?.status === 'failed') {
        const failureMessage = kemerbetStartupFailureMessage(currentKemerbetSession.startup) +
          ' Check the approval box again before retrying.';
        kemerbetSessionStatus.textContent = failureMessage;
        setNotice(failureMessage);
        return;
      }
      const failureMessage =
        'Private KemerBet sign-in could not start. No credential was accepted. Check the approval box again before retrying.';
      kemerbetSessionStatus.textContent = failureMessage;
      setNotice(failureMessage);
    }
  } finally {
    if (finishKemerbetSessionMutation(mutationId)) scheduleKemerbetSessionPoll();
  }
}

async function stopKemerbetSession({ confirm = true } = {}) {
  if (!requirePrivateKemerbetSessionMutation() || !currentKemerbetSession?.active) return;
  if (confirm && !window.confirm('Stop the private KemerBet sign-in browser now?')) return;
  const mutation = beginKemerbetSessionMutation();
  if (!mutation) return;
  const { lifecycleObservation, mutationId } = mutation;
  clearKemerbetPendingText();
  const requestId = crypto.randomUUID();
  kemerbetSessionStopButton.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-session/stop', {
      method: 'POST', headers: kemerbetSessionMutationHeaders(requestId),
      body: JSON.stringify({ confirmation: 'owner_confirmed_stop_private_kemerbet_session', requestId }),
    });
    if (response.status !== 202) throw new Error('kemerbet_session');
    const payload = await response.json();
    const session = validKemerbetSession(payload && payload.session);
    if (!session || (session.active && session.phase !== 'stopping')) {
      throw new Error('kemerbet_session');
    }
    if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return;
    const rendered = await renderKemerbetSession(
      session,
      payload.securityRecoverySessionAllowed === true,
      lifecycleObservation,
    );
    if (!rendered || !currentKemerbetLifecycleObservation(lifecycleObservation)) return;
    setNotice(session.phase === 'stopping'
      ? 'Private KemerBet sign-in browser is closing cleanly. This page will confirm when it stops.'
      : 'Private KemerBet sign-in browser stopped.');
  } catch (error) {
    if (currentKemerbetLifecycleObservation(lifecycleObservation) &&
        !isSignedOutError(error)) {
      setNotice('Stop acknowledgement is unavailable. Retry Stop immediately.');
    }
  } finally {
    if (finishKemerbetSessionMutation(mutationId)) scheduleKemerbetSessionPoll();
  }
}

async function sendKemerbetSessionInput(input) {
  if (!requirePrivateKemerbetSessionMutation() || !currentKemerbetSession?.active ||
      currentKemerbetSession.phase !== 'login_required' ||
      displayedKemerbetSessionGeneration !== currentKemerbetSession.generation ||
      displayedKemerbetFrameSequence < 1) return;
  const mutation = beginKemerbetSessionMutation();
  if (!mutation) return;
  const { lifecycleObservation, mutationId } = mutation;
  kemerbetInputPending = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-session/input', {
      method: 'POST', headers: kemerbetSessionMutationHeaders(requestId),
      body: JSON.stringify({ ...input, frameSequence: displayedKemerbetFrameSequence, requestId,
        sessionGeneration: displayedKemerbetSessionGeneration }),
    });
    if (!response.ok) throw new Error('kemerbet_session');
    const payload = await response.json();
    const session = validKemerbetSession(payload && payload.session);
    if (!session) throw new Error('kemerbet_session');
    if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return;
    await renderKemerbetSession(
      session,
      payload.securityRecoverySessionAllowed === true,
      lifecycleObservation,
    );
  } catch (error) {
    if (currentKemerbetLifecycleObservation(lifecycleObservation) &&
        !isSignedOutError(error)) {
      setNotice('Private browser input was rejected. Refresh the session before retrying.');
    }
  } finally {
    if (finishKemerbetSessionMutation(mutationId)) {
      kemerbetInputPending = false;
      scheduleKemerbetSessionPoll();
    }
  }
}

function queueKemerbetSessionInput(input) {
  kemerbetInputLane = kemerbetInputLane.then(
    () => sendKemerbetSessionInput(input),
    () => sendKemerbetSessionInput(input),
  );
}

function clearKemerbetPendingText() {
  if (kemerbetTextFlushTimer !== undefined) window.clearTimeout(kemerbetTextFlushTimer);
  kemerbetTextFlushTimer = undefined;
  kemerbetPendingText = '';
}

function flushKemerbetPendingText() {
  if (kemerbetTextFlushTimer !== undefined) window.clearTimeout(kemerbetTextFlushTimer);
  kemerbetTextFlushTimer = undefined;
  const text = kemerbetPendingText;
  kemerbetPendingText = '';
  if (text) queueKemerbetSessionInput({ kind: 'text', text });
}

function bufferKemerbetSessionText(key) {
  if (!/^[\u0020-\u007e]$/.test(key) || key === '\u0060') return;
  kemerbetPendingText += key;
  if (kemerbetPendingText.length >= KEMERBET_TEXT_BATCH_MAX_CHARS) {
    flushKemerbetPendingText();
    return;
  }
  if (kemerbetTextFlushTimer !== undefined) window.clearTimeout(kemerbetTextFlushTimer);
  kemerbetTextFlushTimer = window.setTimeout(
    flushKemerbetPendingText,
    KEMERBET_TEXT_BATCH_DELAY_MS,
  );
}

async function prepareKemerbetAgentProfile() {
  if (!accessToken || kemerbetAgentProfileLoadState !== 'loaded' ||
      !kemerbetRecoveryLaneKnown || activeKemerbetAgentProfileMutationId !== undefined ||
      activeKemerbetAgentProfileLoadId !== undefined ||
      activeKemerbetSessionMutationId !== undefined || kemerbetInputPending ||
      kemerbetAgentProfileForm.dataset.ownerBusy === 'true' ||
      kemerbetReadinessCohortForm.dataset.ownerBusy === 'true') return;
  const unresolvedPendingRequest = readPendingKemerbetAgentProfileRequest();
  const pendingRequest = resolvePendingKemerbetAgentProfileRequestForRecoveryLane(true);
  if (unresolvedPendingRequest && !pendingRequest) {
    applyKemerbetQuarantineMutationBoundary();
    return;
  }
  const configurationReason = pendingRequest?.configurationReason ??
    kemerbetAgentProfileForm.elements.configurationReason.value;
  const recoveryRequired = kemerbetSecurityRecoveryRequired;
  if (kemerbetRecheckSpentFailedTerminal || kemerbetSecurityRecoveryCohortRequired ||
      kemerbetSecurityRecoveryInProgress || !kemerbetAgentProfileConfirmation.checked ||
      !validKemerbetAgentProfileReason(configurationReason) ||
      (configurationReason === 'security_recovery') !== recoveryRequired) return;
  if (!window.confirm(
    pendingRequest
      ? 'Reconcile the pending opaque KemerBet lookup-profile request using its exact request ID and original reason? This does not sign in or move money.'
      : 'Prepare a new opaque KemerBet lookup profile? Any active profile will be retired. This does not sign in or move money.',
  )) return;
  const mutation = beginKemerbetAgentProfileMutation();
  if (!mutation) return;
  const requestId = pendingRequest?.requestId ?? crypto.randomUUID();
  persistPendingKemerbetAgentProfileRequest({ configurationReason, requestId });
  setBusy(kemerbetAgentProfileForm, true);
  updateKemerbetAgentProfileStatus();
  applyKemerbetQuarantineMutationBoundary();
  setNotice(pendingRequest
    ? 'Reconciling the prior no-money KemerBet profile request with its original reason…'
    : 'Preparing the credential-free, no-money KemerBet lookup profile…');
  let terminalFailure = false;
  let specificFailureNotice = false;
  let refreshOwnerQueues = false;
  let mutationFinished = false;
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-agent-profiles/prepare', {
      method: 'POST',
      headers: { 'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-kemerbet-agent-profile-v1',
        'x-idempotency-key': requestId },
      body: JSON.stringify({ configurationReason,
        confirmation: 'owner_confirmed_kemerbet_agent_profile', requestId }),
    });
    if (!currentKemerbetAgentProfileMutation(mutation)) return;
    if (response.status !== 201) {
      const failure = await response.json().catch(() => undefined);
      if (!currentKemerbetAgentProfileMutation(mutation)) return;
      if (response.status === 400 || response.status === 409) {
        terminalFailure = true;
        clearPendingKemerbetAgentProfileRequest();
      }
      if (response.status === 409) {
        specificFailureNotice = true;
        setNotice(failure?.error === 'kemerbet_security_recovery_required'
          ? 'KemerBet security recovery is required. Only the exact security-recovery profile action remains available; no money moved.'
          : 'Stop the current private KemerBet sign-in browser before preparing a new profile. The existing profile was not changed.');
      }
      throw new Error('kemerbet_agent_profile');
    }
    const payload = await response.json();
    if (!currentKemerbetAgentProfileMutation(mutation)) return;
    const profile = validKemerbetAgentProfile(payload && payload.profile);
    if (!profile || profile.configurationReason !== configurationReason) throw new Error('kemerbet_agent_profile');
    clearPendingKemerbetAgentProfileRequest();
    kemerbetAgentProfileConfirmation.checked = false;
    setNotice(profile.profileLabel + ' is prepared. KemerBet login, Transfer, and money movement remain disabled.');
    refreshOwnerQueues = configurationReason === 'security_recovery';
  } catch (error) {
    if (currentKemerbetAgentProfileMutation(mutation) && !isSignedOutError(error)) {
      kemerbetAgentProfileConfirmation.checked = false;
      if (!terminalFailure) {
        setNotice(
          'Profile acknowledgement is uncertain. The exact request ID and original reason are retained; the next confirmed attempt will reconcile only that request. No credential was requested and no money moved.',
        );
      } else if (!specificFailureNotice) {
        setNotice('KemerBet agent-profile preparation was rejected. No credential was requested or retained.');
      }
    }
  } finally {
    mutationFinished = finishKemerbetAgentProfileMutation(mutation);
    if (mutationFinished) {
      setBusy(kemerbetAgentProfileForm, false);
      applyKemerbetQuarantineMutationBoundary();
      updateKemerbetAgentProfileStatus();
    } else {
      kemerbetAgentProfileForm.dataset.ownerBusy = 'false';
    }
  }
  if (!mutationFinished) return;
  if (refreshOwnerQueues) await loadOwnerPlayerQueues();
  else await loadKemerbetAgentProfiles();
}

function validPilotStatus(value) {
  if (!value || typeof value !== 'object') return undefined;
  const pilotRevisionId = typeof value.pilotRevisionId === 'string' ? value.pilotRevisionId : undefined;
  const statusValid = value.pilotStatus === 'draft' || value.pilotStatus === 'armed' || value.pilotStatus === 'stopped';
  const switchValid = value.switchMode === 'disabled' || value.switchMode === 'dry_run' || value.switchMode === 'live';
  if (!pilotRevisionId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(pilotRevisionId) ||
      value.contractVersion !== 1 || !statusValid || !switchValid ||
      typeof value.configurationDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value.configurationDigest) ||
      typeof value.financiallyActive !== 'boolean' || typeof value.withinActiveWindow !== 'boolean' ||
      value.playerCount !== 5 || value.providerCount !== 1 ||
      !Number.isSafeInteger(value.submittingCustomerCount) || value.submittingCustomerCount < 1 || value.submittingCustomerCount > 5 ||
      !Number.isSafeInteger(value.reservedDepositCount) || value.reservedDepositCount < 0 || value.reservedDepositCount > 5 ||
      value.maximumReservationCount !== 5 || value.maximumAggregateMinor !== '12500' ||
      typeof value.reservedAmountMinor !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(value.reservedAmountMinor) ||
      BigInt(value.reservedAmountMinor) > 12500n ||
      typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt)) ||
      (value.financiallyActive && (value.pilotStatus !== 'armed' || value.switchMode !== 'live')) ||
      (value.pilotStatus === 'draft' && value.switchMode !== 'disabled') ||
      (value.pilotStatus === 'armed' && value.switchMode !== 'dry_run' && value.switchMode !== 'live') ||
      (value.pilotStatus === 'stopped' && value.switchMode !== 'disabled')) return undefined;
  return {
    configurationDigest: value.configurationDigest,
    expiresAt: value.expiresAt,
    financiallyActive: value.financiallyActive,
    pilotRevisionId,
    pilotStatus: value.pilotStatus,
    reservedAmountMinor: value.reservedAmountMinor,
    reservedDepositCount: value.reservedDepositCount,
    switchMode: value.switchMode,
    withinActiveWindow: value.withinActiveWindow,
  };
}

function validKemerbetReadinessCohortReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !==
        'alreadyPrepared,identifiersRedacted,moneyMoved,playersPrepared,transferDisabled' ||
      typeof value.alreadyPrepared !== 'boolean' || value.identifiersRedacted !== true ||
      value.moneyMoved !== false || value.playersPrepared !== 5 ||
      value.transferDisabled !== true) return undefined;
  return { alreadyPrepared: value.alreadyPrepared };
}

function updateKemerbetReadinessCohortAvailability() {
  const hasOpenPilot = currentPilot?.pilotStatus === 'draft' ||
    currentPilot?.pilotStatus === 'armed';
  kemerbetReadinessCohortButton.disabled = readinessCohortPrepared ||
    !readinessKemerbetMutationAllowed() ||
    !currentPilotLoaded || hasOpenPilot ||
    eligibleReadinessCohortPlayerCount !== 5 ||
    !kemerbetReadinessCohortConfirmation.checked;
  if (readinessCohortPrepared) {
    kemerbetReadinessCohortStatus.textContent =
      'Prepared for five Players. Identifiers are redacted, Transfer is disabled, and no money moved.';
    return;
  }
  if (!currentPilotLoaded) {
    kemerbetReadinessCohortStatus.textContent =
      'Checking the current private-pilot state before readiness preparation.';
    return;
  }
  if (hasOpenPilot) {
    kemerbetReadinessCohortStatus.textContent =
      'Preparation is blocked by the current ' + currentPilot.pilotStatus +
      ' TeleBirr pilot. Stop that pilot below before preparing the one-use KemerBet readiness ' +
      'cohort. Money remains disabled.';
    return;
  }
  kemerbetReadinessCohortStatus.textContent = eligibleReadinessCohortPlayerCount +
    '/5 currently eligible Players are available. ' +
    (eligibleReadinessCohortPlayerCount === 5
      ? 'The server will independently re-check this exact count.'
      : 'Preparation remains blocked unless the current eligible count is exactly five.');
}

function renderKemerbetReadinessCohortAvailability(players) {
  eligibleReadinessCohortPlayerCount = players.filter((player) =>
    player.playerStatus === 'active' && player.validationStatus === 'valid' &&
    player.decision === 'eligible').length;
  updateKemerbetReadinessCohortAvailability();
}

function strictBase64UrlText(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  try {
    const padding = '='.repeat((4 - value.length % 4) % 4);
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + padding);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const canonical = btoa(text).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    return canonical === value ? text : undefined;
  } catch {
    return undefined;
  }
}

function validCompanionDevicePairingReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !==
        'alreadyIssued,devicePlatform,expiresAt,lookupAllowed,moneyMovementAllowed,pairingOnly,pairingPackage,transferDisabled' ||
      typeof value.alreadyIssued !== 'boolean' ||
      value.devicePlatform !== 'windows' ||
      value.lookupAllowed !== false ||
      value.moneyMovementAllowed !== false ||
      value.pairingOnly !== true ||
      value.transferDisabled !== true ||
      typeof value.expiresAt !== 'string' ||
      !Number.isFinite(Date.parse(value.expiresAt)) ||
      new Date(value.expiresAt).toISOString() !== value.expiresAt ||
      typeof value.pairingPackage !== 'string' ||
      value.pairingPackage.length > 8_192 ||
      !value.pairingPackage.startsWith('fetanagent-companion-pairing-v1.')) return undefined;
  const encoded = value.pairingPackage.slice('fetanagent-companion-pairing-v1.'.length);
  const canonicalJson = strictBase64UrlText(encoded);
  if (!canonicalJson) return undefined;
  try {
    const grant = JSON.parse(canonicalJson);
    const requiredKeys = [
      'schemaVersion', 'protocolMode', 'pairingId', 'pairingNonceDigest', 'issuedAt',
      'expiresAt', 'endpoint', 'signerKeyId', 'serverSigningPublicKeySpki',
      'serverSigningPublicKeySpkiSha256', 'minimumCompanionVersion', 'oneUse',
      'accountMutationAllowed', 'balanceMutationAllowed', 'providerMutationAllowed',
      'paymentAllowed', 'depositAllowed', 'withdrawAllowed', 'transferAllowed',
      'settlementAllowed', 'finalActionAllowed', 'financialActionAllowed',
      'moneyMovementAllowed', 'transferDisabled', 'identifiersRedacted', 'moneyMoved',
    ].sort().join(',');
    if (!grant || typeof grant !== 'object' || Array.isArray(grant) ||
        Object.keys(grant).sort().join(',') !== requiredKeys ||
        grant.schemaVersion !== 1 ||
        grant.protocolMode !== 'local_companion_no_transfer_v1' ||
        typeof grant.pairingId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(grant.pairingId) ||
        typeof grant.pairingNonceDigest !== 'string' ||
        !/^sha256:[0-9a-f]{64}$/.test(grant.pairingNonceDigest) ||
        typeof grant.issuedAt !== 'string' ||
        new Date(grant.issuedAt).toISOString() !== grant.issuedAt ||
        grant.expiresAt !== value.expiresAt ||
        Date.parse(grant.expiresAt) <= Date.parse(grant.issuedAt) ||
        Date.parse(grant.expiresAt) - Date.parse(grant.issuedAt) > 12 * 60 * 60 * 1_000 ||
        grant.endpoint !== 'https://device.fetanagent.com/v1/companion/device/enrollments:pair' ||
        typeof grant.signerKeyId !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(grant.signerKeyId) ||
        typeof grant.serverSigningPublicKeySpki !== 'string' ||
        !/^[A-Za-z0-9_-]+$/.test(grant.serverSigningPublicKeySpki) ||
        typeof grant.serverSigningPublicKeySpkiSha256 !== 'string' ||
        !/^sha256:[0-9a-f]{64}$/.test(grant.serverSigningPublicKeySpkiSha256) ||
        grant.minimumCompanionVersion !== '0.1.10' || grant.oneUse !== true ||
        grant.accountMutationAllowed !== false || grant.balanceMutationAllowed !== false ||
        grant.providerMutationAllowed !== false || grant.paymentAllowed !== false ||
        grant.depositAllowed !== false || grant.withdrawAllowed !== false ||
        grant.transferAllowed !== false || grant.settlementAllowed !== false ||
        grant.finalActionAllowed !== false || grant.financialActionAllowed !== false ||
        grant.moneyMovementAllowed !== false || grant.transferDisabled !== true ||
        grant.identifiersRedacted !== true || grant.moneyMoved !== false) return undefined;
  } catch {
    return undefined;
  }
  return {
    alreadyIssued: value.alreadyIssued,
    expiresAt: value.expiresAt,
    pairingPackage: value.pairingPackage,
  };
}

function updateCompanionDevicePairingAvailability() {
  if (currentCompanionDevicePairing &&
      Date.parse(currentCompanionDevicePairing.expiresAt) <= Date.now()) {
    clearCompanionDevicePairingPackage();
    clearPendingCompanionDevicePairingRequestId();
  }
  const configured = ownerAuthConfig?.companionDevicePairingConfigured === true;
  companionDevicePairingButton.disabled = !configured ||
    Boolean(currentCompanionDevicePairing) ||
    !companionDevicePairingConfirmation.checked ||
    companionDevicePairingForm.dataset.ownerBusy === 'true';
  if (!ownerAuthConfig) {
    companionDevicePairingStatus.textContent = 'Sign in to check pairing readiness.';
  } else if (!configured) {
    companionDevicePairingStatus.textContent =
      'Windows pairing is disabled until the independent server signing key and bridge are provisioned.';
  } else if (currentCompanionDevicePairing) {
    companionDevicePairingStatus.textContent =
      'One public-key pairing package is ready until ' +
      new Date(currentCompanionDevicePairing.expiresAt).toLocaleString() + '.';
  } else if (readPendingCompanionDevicePairingRequestId()) {
    companionDevicePairingStatus.textContent =
      'A prior request is pending reconciliation. Create will recover that exact package only.';
  } else {
    companionDevicePairingStatus.textContent =
      'Ready to create one twelve-hour public-key pairing package. Lookup and money authority remain disabled.';
  }
}

function showCompanionDevicePairing(receipt) {
  clearCompanionDevicePairingPackage();
  currentCompanionDevicePairing = receipt;
  companionDevicePairingPackage.textContent = receipt.pairingPackage;
  companionDevicePairingReceipt.hidden = false;
  companionDevicePairingConfirmation.checked = false;
  const delay = Math.max(1, Date.parse(receipt.expiresAt) - Date.now());
  companionDevicePairingExpiryTimer = window.setTimeout(() => {
    if (currentCompanionDevicePairing?.pairingPackage !== receipt.pairingPackage) return;
    clearCompanionDevicePairingPackage();
    clearPendingCompanionDevicePairingRequestId();
    updateCompanionDevicePairingAvailability();
  }, delay);
  updateCompanionDevicePairingAvailability();
}

function validCompanionLookupStatus(value, issueReceipt = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const terminal = value.state === 'completed' || value.state === 'review_required';
  const keys = [
    'assignmentId', 'state', 'issuedAt', 'expiresAt', 'playerCount', 'platformCode',
    'lookupMode', 'identifiersRedacted', 'transferDisabled', 'moneyMovementAllowed',
    'moneyMoved',
  ];
  if (terminal) keys.push('completedAt', 'foundCount', 'notFoundCount', 'reviewRequiredCount');
  if (issueReceipt) keys.push('alreadyIssued');
  if (Object.keys(value).sort().join(',') !== keys.sort().join(',') ||
      typeof value.assignmentId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.assignmentId) ||
      !['pending', 'claimed', 'signed', 'completed', 'review_required', 'expired'].includes(value.state) ||
      typeof value.issuedAt !== 'string' || new Date(value.issuedAt).toISOString() !== value.issuedAt ||
      typeof value.expiresAt !== 'string' || new Date(value.expiresAt).toISOString() !== value.expiresAt ||
      Date.parse(value.expiresAt) <= Date.parse(value.issuedAt) ||
      Date.parse(value.expiresAt) - Date.parse(value.issuedAt) > 12 * 60 * 60 * 1_000 ||
      value.playerCount !== 5 || value.platformCode !== 'kemerbet' ||
      value.lookupMode !== 'find_only' || value.identifiersRedacted !== true ||
      value.transferDisabled !== true || value.moneyMovementAllowed !== false ||
      value.moneyMoved !== false ||
      (issueReceipt && typeof value.alreadyIssued !== 'boolean')) return undefined;
  if (terminal) {
    if (typeof value.completedAt !== 'string' ||
        new Date(value.completedAt).toISOString() !== value.completedAt ||
        !Number.isInteger(value.foundCount) || value.foundCount < 0 || value.foundCount > 5 ||
        !Number.isInteger(value.notFoundCount) || value.notFoundCount < 0 || value.notFoundCount > 5 ||
        !Number.isInteger(value.reviewRequiredCount) || value.reviewRequiredCount < 0 ||
        value.reviewRequiredCount > 5 ||
        value.foundCount + value.notFoundCount + value.reviewRequiredCount !== 5) return undefined;
  }
  return value;
}

function clearCompanionLookup() {
  if (companionLookupPollTimer !== undefined) window.clearTimeout(companionLookupPollTimer);
  companionLookupPollTimer = undefined;
  currentCompanionLookup = undefined;
  companionLookupStatusLoadState = 'unknown';
  companionLookupResult.replaceChildren();
  companionLookupResult.hidden = true;
}

function updateCompanionLookupAvailability() {
  const configured = ownerAuthConfig?.companionDevicePairingConfigured === true;
  const profileReady = kemerbetAgentProfileLoadState === 'loaded' &&
    Boolean(activeKemerbetAgentProfileId);
  const lookupStatusReady = companionLookupStatusLoadState === 'loaded';
  const active = currentCompanionLookup &&
    ['pending', 'claimed', 'signed'].includes(currentCompanionLookup.state) &&
    Date.parse(currentCompanionLookup.expiresAt) > Date.now();
  companionLookupButton.disabled = !configured || !profileReady || !lookupStatusReady || active ||
    !companionLookupConfirmation.checked || companionLookupForm.dataset.ownerBusy === 'true';
  if (!ownerAuthConfig) {
    companionLookupStatus.textContent = 'Sign in to check lookup readiness.';
  } else if (!configured) {
    companionLookupStatus.textContent =
      'Signed companion lookup is disabled until the bridge signer is provisioned.';
  } else if (kemerbetAgentProfileLoadState === 'loading' ||
      kemerbetAgentProfileLoadState === 'unknown') {
    companionLookupStatus.textContent = 'Checking the required KemerBet lookup profile…';
  } else if (kemerbetAgentProfileLoadState === 'unavailable') {
    companionLookupStatus.textContent =
      'KemerBet profile readiness is unavailable. Do not issue an exact-five lookup.';
  } else if (!profileReady) {
    companionLookupStatus.textContent =
      'Profile setup is required. Prepare the no-money KemerBet lookup profile before issuing an exact-five assignment.';
  } else if (companionLookupStatusLoadState === 'loading' ||
      companionLookupStatusLoadState === 'unknown') {
    companionLookupStatus.textContent = 'Checking for an existing exact-five assignment…';
  } else if (companionLookupStatusLoadState === 'unavailable') {
    companionLookupStatus.textContent =
      'Signed lookup status is unavailable. Refresh before issuing an exact-five assignment.';
  } else if (currentCompanionLookup?.state === 'pending') {
    companionLookupStatus.textContent = 'Signed assignment is waiting for the paired companion.';
  } else if (currentCompanionLookup?.state === 'claimed') {
    companionLookupStatus.textContent = 'The bridge is signing the exact assignment.';
  } else if (currentCompanionLookup?.state === 'signed') {
    companionLookupStatus.textContent = 'The paired companion is running five read-only lookups.';
  } else if (currentCompanionLookup?.state === 'completed') {
    companionLookupStatus.textContent = 'Five signed read-only lookups completed successfully.';
  } else if (currentCompanionLookup?.state === 'review_required') {
    companionLookupStatus.textContent = 'The signed lookup finished and requires review.';
  } else if (currentCompanionLookup) {
    companionLookupStatus.textContent = 'The prior assignment expired without a final result.';
  } else {
    companionLookupStatus.textContent =
      'Profile and signer prerequisites are present; the server will recheck all no-money readiness gates when you confirm.';
  }
}

function renderCompanionLookup(status) {
  currentCompanionLookup = status;
  companionLookupStatusLoadState = 'loaded';
  companionLookupResult.replaceChildren();
  companionLookupResult.hidden = !status;
  if (status) {
    const facts = [
      ['State', status.state.replace('_', ' ')],
      ['Players', '5'],
      ['Mode', 'Find only'],
      ['Transfer', 'Disabled'],
      ['Money moved', 'No'],
      ['Expires', new Date(status.expiresAt).toLocaleString()],
    ];
    if (status.state === 'completed' || status.state === 'review_required') {
      facts.push(
        ['Found', String(status.foundCount)],
        ['Not found', String(status.notFoundCount)],
        ['Review required', String(status.reviewRequiredCount)],
      );
    }
    for (const [label, value] of facts) {
      const term = document.createElement('dt');
      term.textContent = label;
      const detail = document.createElement('dd');
      detail.textContent = value;
      companionLookupResult.append(term, detail);
    }
  }
  updateCompanionLookupAvailability();
  renderPilotCandidates(eligiblePilotPlayers);
}

function syncRoutineCompanionOverview() {
  const overview = latestSystemOverview;
  if (!overview) {
    systemOverviewCompanion.textContent = accessToken ? 'Status unavailable' : 'Sign in to check.';
    return;
  }
  const lastSeen = overview.routineCompanionLastSeenAt;
  const age = lastSeen === null ? Infinity :
    Date.parse(overview.checkedAt) - Date.parse(lastSeen);
  systemOverviewCompanion.textContent = lastSeen === null
    ? 'No authenticated routine request recorded'
    : age < 120_000
      ? 'Recent authenticated routine request'
      : 'No recent authenticated routine request';
}

function clearCompanionConnection() {
  companionConnectionRequest += 1;
  companionConnectionLoading = false;
  window.clearTimeout(companionConnectionPollTimer);
  window.clearTimeout(companionConnectionExpiryTimer);
  companionConnectionPollTimer = undefined;
  companionConnectionExpiryTimer = undefined;
  companionConnectionStatus.textContent = 'Sign in to check the companion connection.';
  companionConnectionDetail.textContent = '';
  companionConnectionGuidance.textContent = '';
  companionConnectionRefresh.disabled = true;
}

function validCompanionConnection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !==
        'checkedAt,connectedDeviceCount,lastSeenAt,pairedDeviceCount,validDeviceCount') return false;
  const counts = [value.pairedDeviceCount, value.validDeviceCount, value.connectedDeviceCount];
  if (counts.some(count => !Number.isSafeInteger(count) || count < 0) ||
      value.validDeviceCount > value.pairedDeviceCount ||
      value.connectedDeviceCount > value.validDeviceCount) return false;
  const canonicalTime = time => typeof time === 'string' && Number.isFinite(Date.parse(time)) &&
    new Date(time).toISOString() === time;
  if (!canonicalTime(value.checkedAt) ||
      (value.lastSeenAt !== null && !canonicalTime(value.lastSeenAt)) ||
      (value.pairedDeviceCount === 0 && value.lastSeenAt !== null)) return false;
  const age = value.lastSeenAt === null ? Infinity : Date.parse(value.checkedAt) - Date.parse(value.lastSeenAt);
  return age >= 0 && (value.connectedDeviceCount === 0 || age < 60_000);
}

async function loadCompanionConnection() {
  if (!accessToken || document.hidden || companionConnectionLoading) return;
  const generation = ownerAuthGeneration;
  const requestId = ++companionConnectionRequest;
  const startedAt = Date.now();
  companionConnectionLoading = true;
  window.clearTimeout(companionConnectionPollTimer);
  window.clearTimeout(companionConnectionExpiryTimer);
  companionConnectionStatus.textContent = 'Checking companion connection…';
  companionConnectionDetail.textContent = '';
  companionConnectionGuidance.textContent = '';
  companionConnectionRefresh.disabled = true;
  const current = () => generation === ownerAuthGeneration && requestId === companionConnectionRequest && !!accessToken;
  try {
    const response = await ownerRequest('/v1/owner/companion-connection', { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('companion_connection_unavailable');
    const payload = await response.json();
    if (!current()) return;
    if (!payload || Object.keys(payload).join(',') !== 'connection' ||
        !validCompanionConnection(payload.connection)) throw new Error('invalid_connection_status');
    const connection = payload.connection;
    const freshnessRemaining = connection.lastSeenAt === null ? 0 :
      60_000 - (Date.parse(connection.checkedAt) - Date.parse(connection.lastSeenAt)) - Math.max(0, Date.now() - startedAt);
    companionConnectionDetail.textContent =
      'Paired devices: ' + connection.pairedDeviceCount + '. Valid pairings: ' + connection.validDeviceCount +
      '. Last successful check-in: ' + (connection.lastSeenAt === null ? 'not received yet' : new Date(connection.lastSeenAt).toLocaleString()) +
      '. Checked: ' + new Date(connection.checkedAt).toLocaleString() + '.';
    if (connection.pairedDeviceCount === 0) {
      companionConnectionStatus.textContent = 'No paired companion';
      companionConnectionGuidance.textContent = 'Use the pairing section below to enroll this computer once.';
    } else if (connection.validDeviceCount === 0) {
      companionConnectionStatus.textContent = 'Pairing needs attention';
      companionConnectionGuidance.textContent = 'The saved pairing has expired or been revoked, or its server signing certificate is not currently valid. Check the pairing before trying again.';
    } else if (connection.connectedDeviceCount > 0 && freshnessRemaining > 0) {
      companionConnectionStatus.textContent = 'Connected — ' + connection.connectedDeviceCount + ' of ' + connection.validDeviceCount + ' valid paired devices checked in recently';
      companionConnectionGuidance.textContent = 'Keep the installed companion and its separate Chrome window open. There is no need to download or pair it again.';
      companionConnectionExpiryTimer = window.setTimeout(() => {
        if (!current()) return;
        companionConnectionStatus.textContent = 'Connection status needs refresh';
        companionConnectionGuidance.textContent = 'The last displayed check-in is no longer recent. Refresh to check again.';
        void loadCompanionConnection();
      }, freshnessRemaining);
    } else {
      companionConnectionStatus.textContent = connection.lastSeenAt === null ? 'Paired — awaiting first check-in' : 'Paired — no recent check-in';
      companionConnectionGuidance.textContent = 'Open Start FetanAgent Companion.vbs from the folder already installed on this computer. Check its separate Chrome window and your internet connection. This status cannot tell whether the app is closed, offline, or waiting for sign-in. Do not re-pair just because a check-in is missing.';
    }
  } catch (error) {
    if (current() && !isSignedOutError(error)) {
      companionConnectionStatus.textContent = 'Connection status unavailable';
      companionConnectionDetail.textContent = '';
      companionConnectionGuidance.textContent = 'The server check did not complete. Refresh to try again; this does not mean the companion is signed out.';
    }
  } finally {
    if (current()) {
      companionConnectionLoading = false;
      companionConnectionRefresh.disabled = false;
      companionConnectionPollTimer = window.setTimeout(() => void loadCompanionConnection(), 20_000);
    }
  }
}

companionConnectionRefresh.addEventListener('click', () => void loadCompanionConnection());
document.addEventListener('visibilitychange', () => {
  clearCompanionConnection();
  if (accessToken) {
    companionConnectionStatus.textContent = 'Connection status needs refresh';
    if (!document.hidden) {
      void loadCompanionConnection();
      void loadSystemOverview();
    } else {
      window.clearTimeout(systemOverviewPollTimer);
      systemOverviewPollTimer = undefined;
    }
  }
});

function scheduleCompanionLookupStatus() {
  if (companionLookupPollTimer !== undefined) window.clearTimeout(companionLookupPollTimer);
  companionLookupPollTimer = undefined;
  if (!currentCompanionLookup ||
      !['pending', 'claimed', 'signed'].includes(currentCompanionLookup.state)) return;
  companionLookupPollTimer = window.setTimeout(() => void loadCompanionLookupStatus(), 2_000);
}

async function loadCompanionLookupStatus() {
  companionLookupStatusLoadState = 'loading';
  updateCompanionLookupAvailability();
  try {
    const response = await ownerRequest('/v1/owner/companion-exact-five-lookup/status', {
      method: 'GET', headers: {},
    });
    if (!response.ok) throw new Error('companion_lookup_status');
    const payload = await response.json();
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
        Object.keys(payload).join(',') !== 'lookup') throw new Error('companion_lookup_status');
    const status = payload.lookup === null ? undefined : validCompanionLookupStatus(payload.lookup);
    if (payload.lookup !== null && !status) throw new Error('companion_lookup_status');
    renderCompanionLookup(status);
    if (status) clearPendingCompanionLookupRequestId();
  } catch (error) {
    if (!isSignedOutError(error)) {
      companionLookupStatusLoadState = 'unavailable';
      updateCompanionLookupAvailability();
    }
  } finally {
    scheduleCompanionLookupStatus();
  }
}

function companionLookupMutationHeaders(requestId) {
  return {
    'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'owner-companion-exact-five-lookup-v1',
    'x-idempotency-key': requestId,
  };
}

async function issueCompanionLookup() {
  if (ownerAuthConfig?.companionDevicePairingConfigured !== true ||
      kemerbetAgentProfileLoadState !== 'loaded' || !activeKemerbetAgentProfileId ||
      companionLookupStatusLoadState !== 'loaded' ||
      !companionLookupConfirmation.checked ||
      (currentCompanionLookup && ['pending', 'claimed', 'signed'].includes(currentCompanionLookup.state))) return;
  if (!window.confirm(
    'Run exactly five find-only KemerBet Player-ID lookups on the paired local companion? ' +
    'Amount, Notes, Transfer, settlement, execution, and money movement remain disabled.',
  )) return;
  const requestId = readPendingCompanionLookupRequestId() ?? crypto.randomUUID();
  persistPendingCompanionLookupRequestId(requestId);
  setBusy(companionLookupForm, true);
  setNotice('Issuing the signed exact-five read-only lookup assignment…');
  let terminalFailure = false;
  try {
    const response = await ownerRequest('/v1/owner/companion-exact-five-lookup', {
      method: 'POST',
      headers: companionLookupMutationHeaders(requestId),
      body: JSON.stringify({
        confirmation: 'owner_confirmed_exact_five_find_only_no_money',
        requestId,
      }),
    });
    if (response.status !== 200 && response.status !== 201) {
      const failure = await response.json().catch(() => undefined);
      if (response.status === 400 || response.status === 409) {
        terminalFailure = true;
        clearPendingCompanionLookupRequestId();
      }
      if (response.status === 409 && failure?.error === 'companion_lookup_not_ready') {
        setNotice(
          'Lookup is not ready: keep every money switch disabled and verify one active no-money KemerBet lookup profile, exactly five eligible Players, and one active paired companion.',
        );
      }
      throw new Error('companion_lookup_issue');
    }
    const receipt = validCompanionLookupStatus(await response.json(), true);
    if (!receipt || (response.status === 200) !== receipt.alreadyIssued) {
      throw new Error('companion_lookup_receipt');
    }
    clearPendingCompanionLookupRequestId();
    companionLookupConfirmation.checked = false;
    renderCompanionLookup(receipt);
    scheduleCompanionLookupStatus();
    setNotice(
      receipt.alreadyIssued
        ? 'The exact signed assignment was reconciled. Waiting for its redacted result.'
        : 'Signed exact-five assignment issued. The local companion will return redacted counts only.',
    );
  } catch (error) {
    if (!isSignedOutError(error) && !terminalFailure) {
      setNotice(
        'Lookup acknowledgement is uncertain. The same request ID is retained and status will be reconciled without issuing a blind duplicate.',
      );
      await loadCompanionLookupStatus();
    }
  } finally {
    setBusy(companionLookupForm, false);
    updateCompanionLookupAvailability();
  }
}

function validTelebirrDevicePairingReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !==
        'alreadyIssued,assignmentPollingAllowed,expiresAt,moneyMovementAllowed,pairingOnly,pairingPackage' ||
      typeof value.alreadyIssued !== 'boolean' ||
      value.assignmentPollingAllowed !== false ||
      value.moneyMovementAllowed !== false ||
      value.pairingOnly !== true ||
      typeof value.expiresAt !== 'string' ||
      !Number.isFinite(Date.parse(value.expiresAt)) ||
      new Date(value.expiresAt).toISOString() !== value.expiresAt ||
      typeof value.pairingPackage !== 'string' ||
      value.pairingPackage.length > 1_024 ||
      !value.pairingPackage.startsWith('fetanagent-pairing-v1.')) return undefined;
  const encoded = value.pairingPackage.slice('fetanagent-pairing-v1.'.length);
  const canonicalJson = strictBase64UrlText(encoded);
  if (!canonicalJson) return undefined;
  try {
    const grant = JSON.parse(canonicalJson);
    if (!grant || typeof grant !== 'object' || Array.isArray(grant) ||
        Object.keys(grant).sort().join(',') !==
          'expiresAt,pairingId,pairingNonceDigest,schemaVersion' ||
        grant.schemaVersion !== 1 ||
        typeof grant.pairingId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(grant.pairingId) ||
        typeof grant.pairingNonceDigest !== 'string' ||
        !/^sha256:[0-9a-f]{64}$/.test(grant.pairingNonceDigest) ||
        grant.expiresAt !== value.expiresAt ||
        JSON.stringify({
          schemaVersion: 1,
          pairingId: grant.pairingId,
          pairingNonceDigest: grant.pairingNonceDigest,
          expiresAt: grant.expiresAt,
        }) !== canonicalJson) return undefined;
  } catch {
    return undefined;
  }
  return {
    alreadyIssued: value.alreadyIssued,
    expiresAt: value.expiresAt,
    pairingPackage: value.pairingPackage,
  };
}

function telebirrDevicePairingPilotReady() {
  return currentPilotLoaded && currentPilot &&
    currentPilot.pilotStatus === 'armed' &&
    currentPilot.switchMode === 'dry_run' &&
    !currentPilot.financiallyActive &&
    currentPilot.withinActiveWindow &&
    Date.parse(currentPilot.expiresAt) > Date.now();
}

function updateTelebirrDevicePairingAvailability() {
  if (currentTelebirrDevicePairing &&
      Date.parse(currentTelebirrDevicePairing.expiresAt) <= Date.now()) {
    clearTelebirrDevicePairingPackage();
    clearPendingTelebirrDevicePairingRequestId();
  }
  const configured = ownerAuthConfig?.telebirrDevicePairingConfigured === true;
  const ready = configured && telebirrDevicePairingPilotReady();
  telebirrDevicePairingButton.disabled = !ready ||
    Boolean(currentTelebirrDevicePairing) ||
    !telebirrDevicePairingConfirmation.checked ||
    telebirrDevicePairingForm.dataset.ownerBusy === 'true';

  if (!ownerAuthConfig) {
    telebirrDevicePairingStatus.textContent = 'Sign in to check pairing readiness.';
  } else if (!configured) {
    telebirrDevicePairingStatus.textContent =
      'Pairing is disabled until the reviewed server and assignment signing keys are provisioned.';
  } else if (!currentPilotLoaded) {
    telebirrDevicePairingStatus.textContent = 'Checking the current private-pilot state.';
  } else if (!currentPilot) {
    telebirrDevicePairingStatus.textContent =
      'Prepare and arm the fixed TeleBirr pilot in dry-run before pairing the phone.';
  } else if (currentPilot.financiallyActive || currentPilot.switchMode === 'live') {
    telebirrDevicePairingStatus.textContent =
      'Pairing is blocked because financial authority is active. Emergency-stop the pilot.';
  } else if (currentPilot.pilotStatus === 'draft') {
    telebirrDevicePairingStatus.textContent =
      'Arm the reviewed dry-run configuration before pairing the phone.';
  } else if (currentPilot.pilotStatus !== 'armed' ||
      currentPilot.switchMode !== 'dry_run' ||
      !currentPilot.withinActiveWindow ||
      Date.parse(currentPilot.expiresAt) <= Date.now()) {
    telebirrDevicePairingStatus.textContent =
      'The current pilot is stopped, outside its active window, or expired. Pairing remains blocked.';
  } else if (currentTelebirrDevicePairing) {
    telebirrDevicePairingStatus.textContent =
      'One pairing-only package is ready until ' +
      new Date(currentTelebirrDevicePairing.expiresAt).toLocaleString() + '.';
  } else if (readPendingTelebirrDevicePairingRequestId()) {
    telebirrDevicePairingStatus.textContent =
      'A prior request is pending reconciliation. Create will recover that exact package only.';
  } else {
    telebirrDevicePairingStatus.textContent =
      'Ready to create one twelve-hour pairing-only package. Money authority remains disabled.';
  }
}

function showTelebirrDevicePairing(receipt) {
  clearTelebirrDevicePairingPackage();
  currentTelebirrDevicePairing = receipt;
  telebirrDevicePairingPackage.textContent = receipt.pairingPackage;
  telebirrDevicePairingReceipt.hidden = false;
  telebirrDevicePairingConfirmation.checked = false;
  const delay = Math.max(1, Date.parse(receipt.expiresAt) - Date.now());
  telebirrDevicePairingExpiryTimer = window.setTimeout(() => {
    if (currentTelebirrDevicePairing?.pairingPackage !== receipt.pairingPackage) return;
    clearTelebirrDevicePairingPackage();
    clearPendingTelebirrDevicePairingRequestId();
    updateTelebirrDevicePairingAvailability();
  }, delay);
  updateTelebirrDevicePairingAvailability();
}

function updatePilotPreparationAvailability() {
  pilotPrepareButton.disabled = !pilotDryRunMutationAllowed() || Boolean(currentPilot) ||
    selectedPilotPlayerIds.size !== 5 ||
    !pilotConfirmation.checked;
}

function renderPilotCandidates(players) {
  eligiblePilotPlayers = players.filter((player) => player.playerStatus === 'active' &&
    player.validationStatus === 'valid' && player.decision === 'eligible');
  for (const selected of [...selectedPilotPlayerIds]) {
    if (!eligiblePilotPlayers.some((player) => player.playerId === selected)) {
      selectedPilotPlayerIds.delete(selected);
    }
  }
  pilotCandidateList.replaceChildren();
  pilotReadiness.textContent = eligiblePilotPlayers.length + '/5 currently eligible Players are available. ' +
    (eligiblePilotPlayers.length < 5
      ? 'Preparation remains blocked until exactly five are ready.'
      : 'Select exactly five for the fixed cohort.');
  if (eligiblePilotPlayers.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No active, valid, currently eligible Player IDs.';
    pilotCandidateList.append(empty);
  }
  for (const player of eligiblePilotPlayers) {
    const label = document.createElement('label');
    label.className = 'request-card pilot-choice';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.kemerbetStateMutation = 'pilot_dry_run';
    checkbox.checked = selectedPilotPlayerIds.has(player.playerId);
    checkbox.disabled = !pilotDryRunMutationAllowed() || Boolean(currentPilot);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedPilotPlayerIds.add(player.playerId);
      else selectedPilotPlayerIds.delete(player.playerId);
      updatePilotPreparationAvailability();
    });
    const text = document.createElement('span');
    text.textContent = player.playerId + ' · active · valid · eligible';
    label.append(checkbox, text);
    pilotCandidateList.append(label);
  }
  updatePilotPreparationAvailability();
}

function renderPilotStatus(pilot, statusLoaded = true) {
  currentPilotLoaded = statusLoaded;
  currentPilot = pilot;
  if (statusLoaded && !telebirrDevicePairingPilotReady()) {
    clearTelebirrDevicePairingPackage();
    clearPendingTelebirrDevicePairingRequestId();
  }
  pilotStatusFacts.replaceChildren();
  pilotStatusPanel.hidden = !pilot;
  if (!pilot) {
    renderPilotCandidates(eligiblePilotPlayers);
    updateKemerbetReadinessCohortAvailability();
    updateTelebirrDevicePairingAvailability();
    return;
  }
  const facts = [
    ['State', pilot.pilotStatus],
    ['Financial switch', pilot.switchMode],
    ['Financially active', pilot.financiallyActive ? 'YES — stop immediately' : 'No'],
    ['Within twelve-hour window', pilot.withinActiveWindow ? 'Yes' : 'No'],
    ['Reservations', String(pilot.reservedDepositCount) + '/5'],
    ['Reserved amount', String(Number(pilot.reservedAmountMinor) / 100) + ' / 125 ETB'],
    ['Expires', new Date(pilot.expiresAt).toLocaleString()],
  ];
  for (const [label, value] of facts) {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value;
    pilotStatusFacts.append(term, detail);
  }
  pilotArmButton.disabled = !pilotDryRunMutationAllowed() ||
    pilot.pilotStatus !== 'draft' || pilot.financiallyActive ||
    Date.parse(pilot.expiresAt) <= Date.now();
  pilotStopButton.disabled = pilot.pilotStatus === 'stopped';
  renderPilotCandidates(eligiblePilotPlayers);
  updateKemerbetReadinessCohortAvailability();
  updateTelebirrDevicePairingAvailability();
}

async function loadCurrentPilot() {
  pilotRefreshButton.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/private-live-deposit-pilots/current', {
      method: 'GET', headers: {},
    });
    if (!response.ok) throw new Error('pilot_status');
    const payload = await response.json();
    if (!payload || (payload.pilot !== null && !validPilotStatus(payload.pilot))) throw new Error('pilot_status');
    renderPilotStatus(payload.pilot === null ? undefined : validPilotStatus(payload.pilot));
  } catch (error) {
    currentPilotLoaded = false;
    if (!currentPilot) renderPilotStatus(undefined, false);
    else {
      updateKemerbetReadinessCohortAvailability();
      updateTelebirrDevicePairingAvailability();
    }
    if (!isSignedOutError(error)) setNotice('Current private-pilot status is unavailable. Do not prepare or arm.');
  } finally {
    pilotRefreshButton.disabled = false;
  }
}

function validDepositIntake(value) {
  if (!value || typeof value !== 'object') return undefined;
  const depositIntentId = typeof value.depositIntentId === 'string' ? value.depositIntentId : undefined;
  const playerId = typeof value.playerId === 'string' ? value.playerId : undefined;
  const amountMinor = typeof value.amountMinor === 'string' ? value.amountMinor : undefined;
  const receiverAccountMasked = typeof value.receiverAccountMasked === 'string' ? value.receiverAccountMasked : undefined;
  const reference = value.submittedReferenceMasked;
  const hasSubmission = value.submissionStatus === 'received' && typeof value.submittedAt === 'string' &&
    Number.isFinite(Date.parse(value.submittedAt)) && typeof reference === 'string' && /^\\*{3}[A-Z0-9._-]{4}$/.test(reference);
  const hasNoSubmission = value.submissionStatus === undefined && value.submittedAt === undefined && reference === undefined;
  if (!depositIntentId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(depositIntentId) ||
      !playerId || !/^[^\\s\\u0000-\\u001f\\u007f]{1,64}$/.test(playerId) || !amountMinor || !/^[1-9][0-9]*$/.test(amountMinor) ||
      value.currencyCode !== 'ETB' || value.providerCode !== 'cbe_birr' || value.depositStatus !== 'intake_received' ||
      !receiverAccountMasked || !/^\\*{3,}[A-Za-z0-9._-]{2,16}$/.test(receiverAccountMasked) ||
      typeof value.openedAt !== 'string' || !Number.isFinite(Date.parse(value.openedAt)) ||
      typeof value.paymentDeadline !== 'string' || !Number.isFinite(Date.parse(value.paymentDeadline)) ||
      !(hasSubmission || hasNoSubmission)) return undefined;
  return { amountMinor, depositIntentId, openedAt: value.openedAt, paymentDeadline: value.paymentDeadline,
    playerId, receiverAccountMasked, reference };
}

function validReceiverChangeReview(value) {
  if (!value || typeof value !== 'object') return undefined;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const maskedReceiver = /^\\*{3,}[A-Za-z0-9._-]{2,16}$/;
  if (typeof value.caseId !== 'string' || !uuid.test(value.caseId) ||
      typeof value.playerId !== 'string' || !/^[^\\s\\u0000-\\u001f\\u007f]{1,64}$/.test(value.playerId) ||
      typeof value.referenceMasked !== 'string' || !/^\\*{3}[A-Z0-9]{4}$/.test(value.referenceMasked) ||
      typeof value.instructedReceiverMasked !== 'string' || !maskedReceiver.test(value.instructedReceiverMasked) ||
      typeof value.candidateReceiverMasked !== 'string' || !maskedReceiver.test(value.candidateReceiverMasked) ||
      typeof value.submittedAt !== 'string' || !Number.isFinite(Date.parse(value.submittedAt)) ||
      typeof value.recordedAt !== 'string' || !Number.isFinite(Date.parse(value.recordedAt)) ||
      value.reasonCode !== 'receiver_changed_during_instruction') return undefined;
  return value;
}

function renderReceiverChangeReviews(reviews, olderPage) {
  if (!olderPage) clearReceiverChangeReviews();
  if (reviews.length === 0) {
    if (olderPage) return;
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No receiver-change cases in the latest results.';
    receiverChangeReviewList.append(empty);
    return;
  }
  for (const review of reviews) {
    const card = document.createElement('article');
    card.className = 'request-card';
    const title = document.createElement('h3');
    title.textContent = 'Player ' + review.playerId + ' · reference ' + review.referenceMasked;
    const metadata = document.createElement('p');
    metadata.className = 'request-meta';
    metadata.textContent = 'Instruction receiver ' + review.instructedReceiverMasked +
      ' · submission receiver ' + review.candidateReceiverMasked +
      ' · submitted ' + new Date(review.submittedAt).toLocaleString() +
      ' · case ' + review.caseId;
    const warning = document.createElement('p');
    warning.className = 'pilot-warning';
    warning.textContent = 'Manual evidence required. No automatic Player credit is permitted for this submission.';
    card.append(title, metadata, warning);
    receiverChangeReviewList.append(card);
  }
}

async function loadReceiverChangeReviews(beforeCaseId) {
  const olderPage = typeof beforeCaseId === 'string';
  const generation = ownerAuthGeneration;
  const requestId = ++receiverChangeReviewRequest;
  const current = () => generation === ownerAuthGeneration &&
    requestId === receiverChangeReviewRequest && Boolean(accessToken);
  receiverChangeReviewRefresh.disabled = true;
  receiverChangeReviewOlder.disabled = true;
  try {
    const url = '/v1/owner/routine-telebirr-receiver-change-reviews?limit=25' +
      (olderPage ? '&beforeCaseId=' + encodeURIComponent(beforeCaseId) : '');
    const response = await ownerRequest(url, {
      method: 'GET', headers: {},
    });
    if (!response.ok) throw new Error('receiver_change_reviews');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.reviews) || payload.reviews.length > 25) {
      throw new Error('receiver_change_reviews');
    }
    const reviews = payload.reviews.map(validReceiverChangeReview);
    if (reviews.some((review) => !review)) throw new Error('receiver_change_reviews');
    if (!current()) return;
    renderReceiverChangeReviews(reviews, olderPage);
    receiverChangeReviewCursor = reviews.length === 25 ? reviews[24].caseId : undefined;
    receiverChangeReviewOlder.hidden = receiverChangeReviewCursor === undefined;
  } catch (error) {
    if (current()) {
      if (!olderPage) clearReceiverChangeReviews();
      if (!isSignedOutError(error)) setNotice('TeleBirr receiver-change cases are unavailable. No review action was taken.');
    }
  } finally {
    if (current()) {
      receiverChangeReviewRefresh.disabled = false;
      receiverChangeReviewOlder.disabled = false;
    }
  }
}

async function loadTelebirrFastAlerts() {
  const generation = ownerAuthGeneration;
  try {
    const response = await ownerRequest('/v1/owner/routine-telebirr-fast-alerts', {
      method: 'GET', headers: {},
    });
    if (!response.ok) throw new Error('telebirr_fast_alerts');
    const summary = await response.json();
    if (!summary || !Number.isSafeInteger(summary.heldCount) || summary.heldCount < 0 ||
      typeof summary.receiptLayoutChanged !== 'boolean') {
      throw new Error('telebirr_fast_alerts');
    }
    if (generation !== ownerAuthGeneration || !accessToken) return;
    telebirrFastAlertStatus.textContent = summary.receiptLayoutChanged
      ? summary.heldCount + ' payment(s) held for review. TeleBirr receipt layout may have changed; check before rejecting any receipt.'
      : summary.heldCount > 0
        ? summary.heldCount + ' payment(s) held for review. No automatic credit will run for these submissions.'
        : 'No TeleBirr payments held for review.';
  } catch (error) {
    if (generation === ownerAuthGeneration && accessToken && !isSignedOutError(error)) {
      telebirrFastAlertStatus.textContent = 'Payment review alerts are temporarily unavailable.';
    }
  }
}

function transactionDate(value) {
  return value ? new Date(value).toLocaleString('en-ET', {
    timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short',
  }) : 'Not verified';
}

function transactionFact(list, label, value) {
  const name = document.createElement('dt');
  name.textContent = label;
  const detail = document.createElement('dd');
  detail.textContent = value;
  list.append(name, detail);
}

function validManualPaymentCase(value) {
  return value && typeof value === 'object' &&
    ['pending','approved','rejected'].includes(value.status) &&
    ['telebirr','cbe_birr'].includes(value.providerCode) &&
    (value.caseId === null || (typeof value.caseId === 'string' && value.caseId.length === 36)) &&
    (value.candidateId === null || (typeof value.candidateId === 'string' && value.candidateId.length === 36)) &&
    (value.legacyCandidateId === null ||
      (typeof value.legacyCandidateId === 'string' && value.legacyCandidateId.length === 36)) &&
    (value.paymentEventId === null || (typeof value.paymentEventId === 'string' && value.paymentEventId.length === 36)) &&
    (value.referenceMasked === null ||
      (typeof value.referenceMasked === 'string' && value.referenceMasked.startsWith('***') &&
        value.referenceMasked.length === 7)) &&
    (value.reference === undefined || value.reference === null ||
      (typeof value.reference === 'string' && /^[A-Z0-9]{8,32}$/.test(value.reference) &&
        value.reference.endsWith(value.referenceMasked?.slice(-4) || ''))) &&
    (value.amountMinor === null ||
      (typeof value.amountMinor === 'string' && Number.isSafeInteger(Number(value.amountMinor)) &&
        Number(value.amountMinor) >= 1 && Number(value.amountMinor) <= 9999999999)) &&
    (value.paymentEventId === null || value.amountMinor !== null) &&
    (value.receiverAccountId === null ||
      (typeof value.receiverAccountId === 'string' && value.receiverAccountId.length === 36)) &&
    (value.receiverAccountMasked === null || typeof value.receiverAccountMasked === 'string') &&
    (value.receiverAccount === undefined || value.receiverAccount === null ||
      (typeof value.receiverAccount === 'string' && /^[0-9]{9,24}$/.test(value.receiverAccount) &&
        value.receiverAccount.endsWith(value.receiverAccountMasked?.slice(-4) || ''))) &&
    typeof value.playerId === 'string' &&
    /^[^\s\u0000-\u001f\u007f]{1,64}$/.test(value.playerId) &&
    typeof value.statusDetail === 'string' && value.statusDetail.length <= 160 &&
    [null,'awaiting_manual_credit','manually_credited','rejected'].includes(value.ownerCaseStatus) &&
    typeof value.canApprove === 'boolean' && typeof value.canReject === 'boolean' &&
    typeof value.pauseReview === 'boolean' &&
    typeof value.canRecordStoppedCredit === 'boolean' &&
    typeof value.canRecordFencedOutsideCredit === 'boolean' &&
    (!value.canApprove || (value.status === 'pending' && value.canReject)) &&
    (!value.canRecordStoppedCredit ||
      (value.status === 'pending' && value.candidateId !== null &&
        value.paymentEventId !== null &&
        ((!value.canApprove && !value.canReject) ||
          (value.canApprove && value.canReject &&
            value.statusDetail === 'Automatic window expired; Owner decision needed')))) &&
    (!value.canRecordFencedOutsideCredit ||
      (value.status === 'pending' && value.candidateId !== null &&
        value.paymentEventId !== null && !value.canApprove && !value.canReject &&
        !value.canRecordStoppedCredit)) &&
    Number.isFinite(Date.parse(value.submittedAt)) &&
    (value.paymentAt === null || Number.isFinite(Date.parse(value.paymentAt))) &&
    (value.decidedAt === null || Number.isFinite(Date.parse(value.decidedAt))) &&
    (value.completedAt === null || Number.isFinite(Date.parse(value.completedAt))) &&
    (value.rejectionReason === null || typeof value.rejectionReason === 'string');
}

function minorEtb(value) {
  return (Number(value) / 100).toFixed(2) + ' ETB';
}

function manualPaymentHeaders(requestId) {
  return { 'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
    'x-idempotency-key': requestId };
}

async function refreshManualReceiverAccounts() {
  const response = await ownerRequest('/v1/owner/receiver-accounts', {
    method: 'GET', headers: {},
  });
  if (!response.ok) throw new Error('manual_receivers');
  const payload = await response.json();
  if (!payload || !Array.isArray(payload.receivers) || payload.receivers.length > 100)
    throw new Error('manual_receivers');
  const receivers = payload.receivers.map(validReceiver);
  if (receivers.some((receiver) => !receiver)) throw new Error('manual_receivers');
  manualReceiverAccounts = receivers;
}

async function decideManualPaymentCase(value, action, button) {
  if (!accessToken || receiverSmsOldBusy || value.status !== 'pending' ||
      action !== 'reject' || !value.canReject ||
      !(value.candidateId || value.legacyCandidateId)) return;
  const reason = 'Owner rejected this submitted payment after review.';
  receiverSmsOldBusy = true;
  button.disabled = true;
  button.textContent = 'Rejecting…';
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest(
      '/v1/owner/manual-payment-cases/' +
        encodeURIComponent(value.candidateId || value.legacyCandidateId) + '/decision', {
        method: 'POST', headers: manualPaymentHeaders(requestId),
        body: JSON.stringify({ decision: 'reject', reason, requestId, confirmed: true }),
      });
    if (!response.ok) throw new Error('manual_decision');
    setNotice('Rejection recorded. The customer will receive a normal not-credited result.');
    manualPaymentStatusFilter.value = 'rejected';
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('Decision could not be confirmed. Refresh before trying again.');
  } finally {
    receiverSmsOldBusy = false;
    button.disabled = false;
    button.textContent = 'Reject';
    if (accessToken) await Promise.all([loadSubmittedPaymentViews(true),loadReceiverSmsInbox(true)]);
  }
}

function parseEtbMinor(raw) {
  if (typeof raw !== 'string' || !/^[0-9]{1,8}(?:\\.[0-9]{1,2})?$/.test(raw)) return null;
  const parts = raw.split('.');
  const minor = Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2,'0'));
  return Number.isSafeInteger(minor) && minor >= 1 && minor <= 9999999999
    ? String(minor) : null;
}

async function approveSubmittedPayment(value, form) {
  if (!accessToken || receiverSmsOldBusy || value.status !== 'pending' ||
      !value.canApprove || !(value.candidateId || value.legacyCandidateId)) return;
  const hasSms = value.paymentEventId !== null;
  let amountMinor = null;
  let receiverAccountId = null;
  let bankPaymentConfirmed = false;
  if (!hasSms) {
    amountMinor = parseEtbMinor(form.elements.amountEtb.value.trim());
    receiverAccountId = form.elements.receiverAccountId.value;
    bankPaymentConfirmed = form.elements.bankPaymentConfirmed.checked;
    if (amountMinor === null || !receiverAccountId || !bankPaymentConfirmed) {
      setNotice('Enter the bank-confirmed ETB amount and receiving account before approval.');
      return;
    }
  }
  if (value.pauseReview && !form.elements.playerAlreadyCredited?.checked) {
    setNotice('Confirm that you already credited this exact Player and amount in KemerBet.');
    return;
  }
  receiverSmsOldBusy = true;
  const requestId = crypto.randomUUID();
  let nextStep = null;
  let uncertainStep = null;
  try {
    const response = await ownerRequest('/v1/owner/submitted-payments/' +
      encodeURIComponent(value.candidateId || value.legacyCandidateId) + '/approve', {
        method: 'POST', headers: manualPaymentHeaders(requestId),
        body: JSON.stringify({ amountMinor, receiverAccountId, bankPaymentConfirmed,
          requestId, confirmed: true,
          ...(value.pauseReview ? { playerAlreadyCredited: true } : {}) }),
      });
    if (!response.ok) throw new Error('manual_approval');
    const payload = await response.json();
    if (payload?.approved?.status !== 'manually_credited') throw new Error('manual_approval');
    manualPaymentStatusFilter.value = 'approved';
    const amount = minorEtb(hasSms ? value.amountMinor : amountMinor);
    nextStep = value.pauseReview
      ? 'Earlier manual credit recorded for Player ID ' + value.playerId +
        ' (' + amount + '). The customer message is queued.'
      : 'Approved. Customer approval message queued. Credit Player ID ' +
        value.playerId + ' with ' + amount + ' in KemerBet now.';
    setNotice(nextStep);
    receiverSmsOldStatus.textContent = nextStep;
  } catch (error) {
    if (!isSignedOutError(error)) {
      manualPaymentStatusFilter.value = 'approved';
      uncertainStep = value.pauseReview
        ? 'Credit record is uncertain. Check Approved payments before trying again. Do not credit this Player a second time.'
        : 'Approval status is uncertain. Check Approved payments for Player ID ' +
          value.playerId + '. If it appears, credit the Player in KemerBet now. Otherwise return to Pending and retry.';
      setNotice(uncertainStep);
    }
  } finally {
    receiverSmsOldBusy = false;
    if (accessToken) await Promise.all([loadSubmittedPaymentViews(true),loadReceiverSmsInbox(true)]);
    if (accessToken && manualPaymentStatusFilter.value === 'approved' &&
        (nextStep !== null || uncertainStep !== null))
      receiverSmsOldStatus.textContent = nextStep || uncertainStep;
  }
}

function manualApprovalForm(value) {
  const form = document.createElement('form');
  form.className = 'manual-completion-form';
  if (value.paymentEventId === null) {
    const amountLabel = document.createElement('label');
    amountLabel.textContent = 'Amount confirmed in bank record (ETB)';
    const amountInput = document.createElement('input');
    amountInput.type = 'text';
    amountInput.name = 'amountEtb';
    amountInput.inputMode = 'decimal';
    amountInput.placeholder = '75.00';
    amountLabel.append(amountInput);
    const receiverLabel = document.createElement('label');
    receiverLabel.textContent = 'Receiving account shown in bank record';
    const receiverSelect = document.createElement('select');
    receiverSelect.name = 'receiverAccountId';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select receiving account';
    receiverSelect.append(placeholder);
    for (const receiver of manualReceiverAccounts.filter((item) =>
      item.providerCode === value.providerCode)) {
      const option = document.createElement('option');
      option.value = receiver.receiverRevisionId;
      option.textContent = receiver.accountHolderName + ' · ' +
        (receiver.accountReference || receiver.accountReferenceMasked) +
        ' · revision ' + receiver.revision;
      receiverSelect.append(option);
    }
    receiverLabel.append(receiverSelect);
    const bankLabel = document.createElement('label');
    bankLabel.className = 'confirmation-row';
    const bankCheck = document.createElement('input');
    bankCheck.type = 'checkbox';
    bankCheck.name = 'bankPaymentConfirmed';
    const bankText = document.createElement('span');
    bankText.textContent = 'I confirmed this incoming payment in the provider’s bank record.';
    bankLabel.append(bankCheck,bankText);
    form.append(amountLabel,receiverLabel,bankLabel);
  }
  if (value.pauseReview) {
    const creditedLabel = document.createElement('label');
    creditedLabel.className = 'confirmation-row';
    const creditedCheck = document.createElement('input');
    creditedCheck.type = 'checkbox';
    creditedCheck.name = 'playerAlreadyCredited';
    const creditedText = document.createElement('span');
    creditedText.textContent =
      'I already credited this exact Player and amount in KemerBet.';
    creditedLabel.append(creditedCheck,creditedText);
    form.append(creditedLabel);
  }
  const button = document.createElement('button');
  button.type = 'submit';
  button.textContent = 'Approve';
  form.append(button);
  form.addEventListener('submit',(event) => {
    event.preventDefault();
    void approveSubmittedPayment(value,form);
  });
  return form;
}

async function completeManualPayment(value, form, oneClickSms, button) {
  if (!accessToken || receiverSmsOldBusy) return;
  const directSms = !value.caseId;
  const unlinkedSms = directSms && !value.candidateId;
  const signedSms = value.paymentEventId !== null;
  let amountMinor = null;
  let receiverAccountId = null;
  let bankPaymentConfirmed = false;
  if (!signedSms) {
    amountMinor = parseEtbMinor(form.elements.amountEtb.value.trim());
    receiverAccountId = form.elements.receiverAccountId.value;
    bankPaymentConfirmed = form.elements.bankPaymentConfirmed.checked;
    if (amountMinor === null || !receiverAccountId || !bankPaymentConfirmed) {
      setNotice('Enter the confirmed ETB amount, select the receiving account, and confirm the bank record.');
      return;
    }
  }
  if (!oneClickSms && !form.elements.creditConfirmed.checked) {
    setNotice('Confirm the manual credit or resolution before recording it.');
    return;
  }
  const message = unlinkedSms
    ? 'Mark this unmatched received payment as manually credited without a linked Player? This permanently blocks reuse of its reference; no customer is notified.'
    : value.status === 'rejected'
      ? 'Correct this rejection after completing the outside Player credit? The reference stays blocked, and the customer will receive Deposit complete.'
      : 'Confirm that the outside Player credit is complete? FetanAgent will permanently mark this reference used and send the customer Deposit complete.';
  if (!oneClickSms && !window.confirm(message)) return;
  receiverSmsOldBusy = true;
  if (oneClickSms) {
    button.disabled = true;
    button.textContent = 'Recording…';
  }
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/manual-payments/complete', {
      method: 'POST', headers: manualPaymentHeaders(requestId),
      body: JSON.stringify({ caseId: value.caseId || null,
        paymentEventId: directSms ? value.paymentEventId : null,
        amountMinor, receiverAccountId, bankPaymentConfirmed,
        playerCreditedConfirmed: true, requestId }),
    });
    if (!response.ok) throw new Error('manual_completion');
    if (!directSms) manualPaymentStatusFilter.value = 'approved';
    setNotice(unlinkedSms
      ? 'Received payment marked manually credited. Its reference cannot be reused.'
      : 'Manual credit recorded. The customer will receive Deposit complete.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('Completion could not be confirmed. Refresh and check the status before acting again.');
  } finally {
    receiverSmsOldBusy = false;
    if (oneClickSms) {
      button.disabled = false;
      button.textContent = 'Mark manually credited';
    }
    if (accessToken) await Promise.all([loadSubmittedPaymentViews(true),loadReceiverSmsInbox(true)]);
  }
}

async function recordStoppedCredit(value, button) {
  if (!accessToken || receiverSmsOldBusy || !value.canRecordStoppedCredit || !value.candidateId)
    return;
  receiverSmsOldBusy = true;
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = 'Recording…';
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest(
      '/v1/owner/stopped-credits/' + encodeURIComponent(value.candidateId) + '/record', {
        method: 'POST', headers: manualPaymentHeaders(requestId),
        body: JSON.stringify({ playerCreditedConfirmed: true, requestId }),
      });
    if (!response.ok) throw new Error('stopped_credit');
    manualPaymentStatusFilter.value = 'approved';
    setNotice('Outside credit recorded. The customer will receive Deposit complete.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('The credit record could not be confirmed. Refresh before acting again.');
  } finally {
    receiverSmsOldBusy = false;
    button.disabled = false;
    button.textContent = originalLabel;
    if (accessToken) await Promise.all([loadSubmittedPaymentViews(true),loadReceiverSmsInbox(true)]);
  }
}

async function rejectPausedStoppedWalletPayment(value, button) {
  if (!accessToken || receiverSmsOldBusy || !value.pauseReview ||
      !value.canRecordStoppedCredit || !value.candidateId) return;
  if (!window.confirm('Reject this pause-held payment? Confirm that this Player has not been credited for it.'))
    return;
  receiverSmsOldBusy = true;
  button.disabled = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest(
      '/v1/owner/stopped-credits/' + encodeURIComponent(value.candidateId) + '/reject', {
        method: 'POST', headers: manualPaymentHeaders(requestId),
        body: JSON.stringify({ requestId, confirmedNoCredit: true }),
      });
    if (!response.ok) throw new Error('paused_wallet_reject');
    manualPaymentStatusFilter.value = 'rejected';
    setNotice('Pause-held payment rejected. The customer message is queued.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('Rejection could not be confirmed. Refresh before trying again.');
  } finally {
    receiverSmsOldBusy = false;
    button.disabled = false;
    if (accessToken) await loadSubmittedPaymentViews(true);
  }
}

async function recordFencedOutsideCredit(value, credited, reviewed, button) {
  if (!accessToken || receiverSmsOldBusy || !value.canRecordFencedOutsideCredit ||
      !value.candidateId) return;
  if (!credited.checked || !reviewed.checked) {
    setNotice('Confirm the outside credit and check the earlier attempt in KemerBet history.');
    return;
  }
  receiverSmsOldBusy = true;
  button.disabled = true;
  button.textContent = 'Recording…';
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest(
      '/v1/owner/fenced-outside-credits/' + encodeURIComponent(value.candidateId) + '/record', {
        method: 'POST', headers: manualPaymentHeaders(requestId),
        body: JSON.stringify({ playerCreditedConfirmed: true,
          originalAttemptReviewed: true, requestId }),
      });
    if (!response.ok) throw new Error('fenced_outside_credit');
    manualPaymentStatusFilter.value = 'approved';
    setNotice('Outside credit recorded. The earlier automatic outcome remains unconfirmed.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('The credit record could not be confirmed. Refresh before acting again.');
  } finally {
    receiverSmsOldBusy = false;
    button.disabled = false;
    button.textContent = 'Record reviewed outside credit';
    if (accessToken) await Promise.all([loadSubmittedPaymentViews(true),loadReceiverSmsInbox(true)]);
  }
}

function manualCompletionForm(value, oneClickSms = false) {
  const form = document.createElement('form');
  form.className = 'manual-completion-form';
  const hasSms = value.paymentEventId !== null;
  if (!hasSms) {
    const amountLabel = document.createElement('label');
    amountLabel.textContent = 'Confirmed amount (ETB)';
    const amountInput = document.createElement('input');
    amountInput.type = 'text';
    amountInput.name = 'amountEtb';
    amountInput.inputMode = 'decimal';
    amountInput.placeholder = '75.00';
    amountLabel.append(amountInput);
    const receiverLabel = document.createElement('label');
    receiverLabel.textContent = 'Receiving account';
    const receiverSelect = document.createElement('select');
    receiverSelect.name = 'receiverAccountId';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select the account shown in your bank record';
    receiverSelect.append(placeholder);
    for (const receiver of manualReceiverAccounts.filter((item) =>
      item.providerCode === value.providerCode)) {
      const option = document.createElement('option');
      option.value = receiver.receiverRevisionId;
      option.textContent = receiver.accountHolderName + ' · ' +
        (receiver.accountReference || receiver.accountReferenceMasked) +
        ' · revision ' + receiver.revision;
      receiverSelect.append(option);
    }
    receiverLabel.append(receiverSelect);
    const bankLabel = document.createElement('label');
    bankLabel.className = 'confirmation-row';
    const bankCheck = document.createElement('input');
    bankCheck.type = 'checkbox';
    bankCheck.name = 'bankPaymentConfirmed';
    const bankText = document.createElement('span');
    bankText.textContent = 'I confirmed this payment in the provider’s bank records.';
    bankLabel.append(bankCheck,bankText);
    form.append(amountLabel,receiverLabel,bankLabel);
  }
  const creditLabel = document.createElement(oneClickSms ? 'p' : 'label');
  creditLabel.className = oneClickSms ? 'request-meta' : 'confirmation-row';
  if (oneClickSms) {
    creditLabel.textContent = value.candidateId
      ? 'Click only after you have credited this Player in KemerBet.'
      : 'Click to reserve this payment reference against reuse. No Player is linked or notified.';
  } else {
    const creditCheck = document.createElement('input');
    creditCheck.type = 'checkbox';
    creditCheck.name = 'creditConfirmed';
    const creditText = document.createElement('span');
    creditText.textContent = value.caseId || value.candidateId
      ? 'I manually credited the selected Player in KemerBet.'
      : 'I manually resolved this payment outside FetanAgent; no Player is linked.';
    creditLabel.append(creditCheck,creditText);
  }
  const button = document.createElement('button');
  button.type = 'submit';
  button.textContent = 'Mark manually credited';
  form.append(creditLabel,button);
  form.addEventListener('submit',(event) => {
    event.preventDefault();
    void completeManualPayment(value,form,oneClickSms,button);
  });
  return form;
}

function renderManualPaymentCase(value) {
  const card = document.createElement('article');
  card.className = 'request-card';
  const title = document.createElement('h3');
  title.textContent = (value.providerCode === 'cbe_birr' ? 'CBE Birr' : 'TeleBirr') +
    ' · ' + (value.reference || value.referenceMasked || 'Reference not stored');
  const facts = document.createElement('dl');
  facts.className = 'transaction-facts';
  transactionFact(facts,'Status',value.status === 'approved' ? 'Approved' :
    value.status === 'rejected' ? 'Rejected' : 'Pending');
  transactionFact(facts,'Details',value.statusDetail);
  transactionFact(facts,'Submitted',transactionDate(value.submittedAt));
  if (value.legacyCandidateId)
    transactionFact(facts,'Proof','Older signed TeleBirr receipt');
  transactionFact(facts,'Payment time',value.paymentAt
    ? transactionDate(value.paymentAt) : 'No matching phone SMS');
  transactionFact(facts,'Amount',value.amountMinor ? minorEtb(value.amountMinor) : 'Not verified');
  transactionFact(facts,'Receiving account',value.receiverAccount ||
    value.receiverAccountMasked || 'No receiving account confirmed');
  transactionFact(facts,'Player ID',value.playerId);
  if (value.rejectionReason) transactionFact(facts,'Owner reason',value.rejectionReason);
  if (value.decidedAt) transactionFact(facts,'Decision',transactionDate(value.decidedAt));
  if (value.completedAt) transactionFact(facts,'Completed',transactionDate(value.completedAt));
  card.append(title,facts);
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'secondary';
  copy.textContent = 'Copy Player ID';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(value.playerId);
      setNotice('Player ID copied.');
    } catch {
      setNotice('Could not copy the Player ID. Select the visible ID to copy it.');
    }
  });
  card.append(copy);
  if (value.ownerCaseStatus === 'awaiting_manual_credit') {
    const note = document.createElement('p');
    note.className = 'request-meta';
    note.textContent = 'This case was approved under the earlier process. Record the completed manual credit below.';
    card.append(note,manualCompletionForm(value));
  } else if (!value.pauseReview &&
             value.statusDetail === 'Automatic window expired; Owner decision needed' &&
             value.canRecordStoppedCredit && value.canApprove && value.canReject) {
    const note = document.createElement('p');
    note.className = 'request-meta';
    note.textContent = 'Automatic credit expired. Approve, then credit in KemerBet; or record a credit already made outside FetanAgent.';
    const actions = document.createElement('div');
    actions.className = 'expired-payment-actions';
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'danger';
    reject.textContent = 'Reject';
    reject.addEventListener('click',() => void decideManualPaymentCase(value,'reject',reject));
    const record = document.createElement('button');
    record.type = 'button';
    record.className = 'secondary';
    record.textContent = 'Record outside credit';
    record.addEventListener('click',() => void recordStoppedCredit(value,record));
    actions.append(manualApprovalForm(value),reject,record);
    card.append(note,actions);
  } else if (value.pauseReview && value.canRecordStoppedCredit) {
    const note = document.createElement('p');
    note.className = 'request-meta';
    note.textContent = 'Automatic credit stopped before action. Approve only after you have already credited this exact Player and amount in KemerBet.';
    const actions = document.createElement('div');
    actions.className = 'request-actions';
    const approve = document.createElement('button');
    approve.type = 'button';
    approve.textContent = 'Approve';
    approve.addEventListener('click',() => {
      if (window.confirm('I already credited this exact Player and amount in KemerBet. Record that earlier credit?'))
        void recordStoppedCredit(value,approve);
    });
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'danger';
    reject.textContent = 'Reject';
    reject.addEventListener('click',() =>
      void rejectPausedStoppedWalletPayment(value,reject));
    actions.append(approve,reject);
    card.append(note,actions);
  } else if (value.canRecordStoppedCredit) {
    const note = document.createElement('p');
    note.className = 'request-meta';
    note.textContent = 'Automatic credit stopped before the final action. If you already credited this Player outside FetanAgent, record it here. This will not credit the Player again.';
    const record = document.createElement('button');
    record.type = 'button';
    record.textContent = 'Record outside credit';
    record.addEventListener('click',() => void recordStoppedCredit(value,record));
    card.append(note,record);
  } else if (value.canRecordFencedOutsideCredit) {
    const note = document.createElement('p');
    note.className = 'request-meta';
    note.textContent = 'The earlier automatic KemerBet action is unconfirmed. Check this exact Player and amount in KemerBet history before recording a credit you already made outside FetanAgent. This will not transfer again.';
    const form = document.createElement('form');
    form.className = 'manual-completion-form';
    const creditedLabel = document.createElement('label');
    creditedLabel.className = 'confirmation-row';
    const creditedCheck = document.createElement('input');
    creditedCheck.type = 'checkbox';
    creditedCheck.name = 'playerCreditedConfirmed';
    const creditedText = document.createElement('span');
    creditedText.textContent = 'I already credited this exact Player and amount in KemerBet.';
    creditedLabel.append(creditedCheck,creditedText);
    const reviewedLabel = document.createElement('label');
    reviewedLabel.className = 'confirmation-row';
    const reviewedCheck = document.createElement('input');
    reviewedCheck.type = 'checkbox';
    reviewedCheck.name = 'originalAttemptReviewed';
    const reviewedText = document.createElement('span');
    reviewedText.textContent = 'I checked KemerBet history for the earlier automatic attempt and possible duplicate credit.';
    reviewedLabel.append(reviewedCheck,reviewedText);
    const record = document.createElement('button');
    record.type = 'submit';
    record.textContent = 'Record reviewed outside credit';
    form.append(creditedLabel,reviewedLabel,record);
    form.addEventListener('submit',(event) => {
      event.preventDefault();
      void recordFencedOutsideCredit(value,creditedCheck,reviewedCheck,record);
    });
    card.append(note,form);
  } else if (value.status === 'pending') {
    const actions = document.createElement('div');
    actions.className = 'submitted-payment-actions';
    if (value.canApprove) {
      const guidance = document.createElement('p');
      guidance.className = 'request-meta';
      guidance.textContent = value.pauseReview
        ? 'Approve records a credit you already made in KemerBet. Confirm the bank payment and the exact Player first. No automatic credit will run.'
        : 'Approve records this payment as credited and sends the normal customer approval message. Immediately credit this Player ID in KemerBet afterward.';
      actions.append(guidance,manualApprovalForm(value));
    }
    else {
      const approve = document.createElement('button');
      approve.type = 'button';
      approve.textContent = 'Approve';
      approve.disabled = true;
      actions.append(approve);
    }
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'danger';
    reject.textContent = 'Reject';
    reject.disabled = !value.canReject;
    if (value.canReject)
      reject.addEventListener('click',() => void decideManualPaymentCase(value,'reject',reject));
    actions.append(reject);
    card.append(actions);
  } else if (value.ownerCaseStatus === 'rejected') {
    const note = document.createElement('p');
    note.className = 'request-meta';
    note.textContent = 'If you later confirmed this payment and credited the Player outside FetanAgent, record the correction below. The original rejection remains in the Owner record.';
    card.append(note,manualCompletionForm(value));
  }
  return card;
}

function validCbeBankSubmittedPayment(value) {
  return value && typeof value === 'object' &&
    typeof value.candidateId === 'string' && value.candidateId.length === 36 &&
    typeof value.referenceMasked === 'string' && /^\\*{3}[A-Z0-9]{4}$/.test(value.referenceMasked) &&
    (value.reference === undefined ||
      (typeof value.reference === 'string' && /^FT[A-Z0-9]{10}$/.test(value.reference) &&
        value.reference.endsWith(value.referenceMasked.slice(-4)))) &&
    Number.isFinite(Date.parse(value.submittedAt)) &&
    typeof value.playerId === 'string' &&
    /^[^\\s\\u0000-\\u001f\\u007f]{1,64}$/.test(value.playerId) &&
    (value.paymentAt === null || Number.isFinite(Date.parse(value.paymentAt))) &&
    (value.amountMinor === null ||
      (typeof value.amountMinor === 'string' && /^[1-9][0-9]*$/.test(value.amountMinor) &&
        Number(value.amountMinor) <= 1000000000000)) &&
    (value.receiverAccountId === null ||
      (typeof value.receiverAccountId === 'string' && value.receiverAccountId.length === 36)) &&
    (value.receiverAccountMasked === null ||
      (typeof value.receiverAccountMasked === 'string' && /^\\*{3,4}[0-9]{4}$/.test(value.receiverAccountMasked))) &&
    (value.receiverAccount === undefined || value.receiverAccount === null ||
      (typeof value.receiverAccount === 'string' && /^[0-9]{9,24}$/.test(value.receiverAccount) &&
        value.receiverAccount.endsWith(value.receiverAccountMasked?.slice(-4) || ''))) &&
    ['pending','approved','rejected'].includes(value.status) &&
    typeof value.statusDetail === 'string' && value.statusDetail.length > 0 &&
    value.statusDetail.length <= 160 &&
    (value.reviewReason === null ||
      (typeof value.reviewReason === 'string' && /^[a-z_]{3,40}$/.test(value.reviewReason))) &&
    (value.canResolveSettlementFailed === undefined ||
      typeof value.canResolveSettlementFailed === 'boolean') &&
    typeof value.pauseReview === 'boolean' &&
    (value.completedAt === null || Number.isFinite(Date.parse(value.completedAt)));
}

function canResolveCbeBankSubmittedPayment(value) {
  return (value.status === 'pending' &&
      value.reviewReason === 'credit_stopped_before_action') ||
    (['pending','rejected'].includes(value.status) &&
      ['payment_stale','owner_pause'].includes(value.reviewReason) && value.paymentAt &&
      value.receiverAccountId && value.amountMinor &&
      Number(value.amountMinor) >= 2500 && Number(value.amountMinor) <= 2500000);
}

function canResolveCbeBankSettlementFailedPayment(value) {
  return value.status === 'pending' && value.reviewReason === 'settlement_failed' &&
    value.canResolveSettlementFailed === true && !value.pauseReview && value.paymentAt &&
    value.receiverAccountId && value.amountMinor &&
    Number(value.amountMinor) >= 2500 && Number(value.amountMinor) <= 2500000;
}

function canResolveCbeBankUnavailablePayment(value) {
  return ['pending','rejected'].includes(value.status) &&
    (value.reviewReason === 'source_unavailable' ||
      (value.reviewReason === 'owner_pause' && !value.paymentAt));
}

async function resolveCbeBankUnavailablePayment(value, decision, form, button) {
  if (!accessToken || receiverSmsOldBusy ||
      !canResolveCbeBankUnavailablePayment(value)) return;
  let amountMinor = null;
  let receiverAccountId = null;
  let bankHistoryConfirmed = false;
  if (decision === 'approve') {
    amountMinor = parseEtbMinor(form.elements.amountEtb.value.trim());
    receiverAccountId = value.receiverAccountId;
    bankHistoryConfirmed = form.elements.bankHistoryConfirmed.checked;
    if (!amountMinor || Number(amountMinor) < 2500 || Number(amountMinor) > 2500000 ||
        !receiverAccountId || !/^1000[0-9]{9}$/.test(value.receiverAccount || '') ||
        !bankHistoryConfirmed ||
        (value.pauseReview && !form.elements.playerAlreadyCredited?.checked)) {
      setNotice('Confirm the bank-history amount and the full receiving account before approval.');
      return;
    }
  } else {
    bankHistoryConfirmed = form.elements.bankHistoryNoPaymentConfirmed.checked;
    if (!/^1000[0-9]{9}$/.test(value.receiverAccount || '') ||
        !bankHistoryConfirmed) {
      setNotice('Check the full receiving account and confirm no matching payment in CBE bank history before rejection.');
      return;
    }
  }
  const prompt = decision === 'approve'
    ? (value.pauseReview
      ? 'Confirm this exact FT and amount in your CBE bank history and the earlier manual credit to the displayed Player? No automatic credit will run.'
      : 'Approve this CBE Bank payment from your own bank history? FetanAgent will reserve the FT and send the customer approval message. Credit the displayed Player in KemerBet immediately afterward.')
    : 'Reject this CBE Bank payment after reviewing your bank history? Confirm that this Player has not been credited for it.';
  if (!window.confirm(prompt)) return;
  receiverSmsOldBusy = true;
  button.disabled = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/cbe-bank-submitted-payments/' +
      encodeURIComponent(value.candidateId) + '/resolve-unavailable', {
        method: 'POST', headers: manualPaymentHeaders(requestId),
        body: JSON.stringify({ decision, requestId, amountMinor, receiverAccountId,
          bankHistoryConfirmed, confirmed: true,
          ...(value.pauseReview && decision === 'approve'
            ? { playerAlreadyCredited: true } : {}) }),
      });
    if (!response.ok) throw new Error('cbe_bank_unavailable_resolution');
    const payload = await response.json();
    if (payload?.resolution?.status !== decision)
      throw new Error('cbe_bank_unavailable_resolution');
    manualPaymentStatusFilter.value = decision === 'approve' ? 'approved' : 'rejected';
    setNotice(decision === 'approve'
      ? (value.pauseReview
        ? 'Earlier manual credit recorded. The FT is reserved and the customer message is queued.'
        : 'Approved from bank history. Credit Player ID ' + value.playerId + ' with ' +
          minorEtb(amountMinor) + ' in KemerBet now. The FT is reserved.')
      : 'Rejection recorded. The FT is reserved.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('Decision status is uncertain. Refresh the submitted payments before trying again.');
  } finally {
    receiverSmsOldBusy = false;
    button.disabled = false;
    if (accessToken) await loadSubmittedPaymentViews(true);
  }
}

function cbeBankUnavailableForm(value) {
  const section = document.createElement('form');
  section.className = 'manual-completion-form';
  section.addEventListener('submit',(event) => event.preventDefault());
  const amountLabel = document.createElement('label');
  amountLabel.textContent = 'Amount confirmed in CBE bank history (ETB)';
  const amountInput = document.createElement('input');
  amountInput.type = 'text';
  amountInput.name = 'amountEtb';
  amountInput.inputMode = 'decimal';
  amountInput.placeholder = '300.00';
  amountLabel.append(amountInput);
  const bankLabel = document.createElement('label');
  bankLabel.className = 'confirmation-row';
  const bankCheck = document.createElement('input');
  bankCheck.type = 'checkbox';
  bankCheck.name = 'bankHistoryConfirmed';
  const bankText = document.createElement('span');
  bankText.textContent = 'I confirmed this exact incoming FT, amount, and displayed receiving account in my CBE bank history.';
  bankLabel.append(bankCheck,bankText);
  const alreadyCreditedLabel = document.createElement('label');
  alreadyCreditedLabel.className = 'confirmation-row';
  const alreadyCreditedCheck = document.createElement('input');
  alreadyCreditedCheck.type = 'checkbox';
  alreadyCreditedCheck.name = 'playerAlreadyCredited';
  const alreadyCreditedText = document.createElement('span');
  alreadyCreditedText.textContent =
    'I already credited this exact Player and amount in KemerBet.';
  alreadyCreditedLabel.append(alreadyCreditedCheck,alreadyCreditedText);
  const noPaymentLabel = document.createElement('label');
  noPaymentLabel.className = 'confirmation-row';
  const noPaymentCheck = document.createElement('input');
  noPaymentCheck.type = 'checkbox';
  noPaymentCheck.name = 'bankHistoryNoPaymentConfirmed';
  const noPaymentText = document.createElement('span');
  noPaymentText.textContent = 'I checked my CBE bank history and found no incoming payment for this FT to the displayed account.';
  noPaymentLabel.append(noPaymentCheck,noPaymentText);
  const actions = document.createElement('div');
  actions.className = 'request-actions';
  const approve = document.createElement('button');
  approve.type = 'button';
  approve.textContent = 'Approve';
  approve.addEventListener('click',() =>
    void resolveCbeBankUnavailablePayment(value,'approve',section,approve));
  const reject = document.createElement('button');
  reject.type = 'button';
  reject.className = 'danger';
  reject.textContent = 'Reject';
  reject.addEventListener('click',() =>
    void resolveCbeBankUnavailablePayment(value,'reject',section,reject));
  actions.append(approve,reject);
  section.append(amountLabel,bankLabel);
  if (value.pauseReview) section.append(alreadyCreditedLabel);
  section.append(noPaymentLabel,actions);
  return section;
}

async function resolveCbeBankSettlementFailedPayment(value, decision, button) {
  if (!accessToken || receiverSmsOldBusy ||
      !canResolveCbeBankSettlementFailedPayment(value)) return;
  const prompt = decision === 'approve'
    ? 'Approve this verified CBE Bank payment? FetanAgent will reserve the FT and send ' +
      'the customer a credited message. You must credit Player ID ' + value.playerId +
      ' with ' + minorEtb(value.amountMinor) + ' in KemerBet immediately afterward. ' +
      'No automatic credit will run.'
    : 'Reject this verified CBE Bank payment after review? Confirm that the Player has not been credited for it.';
  if (!window.confirm(prompt)) return;
  receiverSmsOldBusy = true;
  button.disabled = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/cbe-bank-submitted-payments/' +
      encodeURIComponent(value.candidateId) + '/resolve', {
        method: 'POST', headers: manualPaymentHeaders(requestId),
        body: JSON.stringify({ decision, requestId, confirmed: true }),
      });
    if (!response.ok) throw new Error('cbe_bank_settlement_failed_resolution');
    const payload = await response.json();
    if (payload?.resolution?.status !== decision)
      throw new Error('cbe_bank_settlement_failed_resolution');
    manualPaymentStatusFilter.value = decision === 'approve' ? 'approved' : 'rejected';
    setNotice(decision === 'approve'
      ? 'Approved. Credit Player ID ' + value.playerId + ' with ' +
        minorEtb(value.amountMinor) + ' in KemerBet now. The customer message is queued.'
      : 'Rejection recorded. The customer message is queued.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice(decision === 'approve'
        ? 'Approval status is uncertain. Refresh submitted payments. If Approved, credit Player ID ' +
          value.playerId + ' with ' + minorEtb(value.amountMinor) +
          ' in KemerBet now. If Pending, do not credit until the decision is confirmed.'
        : 'Rejection status is uncertain. Refresh submitted payments before trying again.');
  } finally {
    receiverSmsOldBusy = false;
    button.disabled = false;
    if (accessToken) await loadSubmittedPaymentViews(true);
  }
}

function cbeBankSettlementFailedForm(value) {
  const section = document.createElement('form');
  section.className = 'manual-completion-form';
  section.addEventListener('submit',(event) => event.preventDefault());
  const actions = document.createElement('div');
  actions.className = 'request-actions';
  for (const [decision,label,className] of [
    ['approve','Approve','primary'],
    ['reject','Reject','danger'],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click',() =>
      void resolveCbeBankSettlementFailedPayment(value,decision,button));
    actions.append(button);
  }
  section.append(actions);
  return section;
}

async function resolveCbeBankStoppedPayment(value, decision, button) {
  if (!accessToken || receiverSmsOldBusy ||
      !canResolveCbeBankSubmittedPayment(value)) return;
  const effectiveDecision = value.pauseReview && decision === 'approve'
    ? 'manually_credited' : decision;
  const prompt = decision === 'approve'
    ? (value.pauseReview
      ? 'Confirm that you already credited this exact Player and amount in KemerBet? This records that earlier credit and sends the customer message.'
      : 'Approve this verified CBE Bank payment? FetanAgent will send the customer a credited message. You must credit the displayed Player ID in KemerBet immediately afterward.')
    : decision === 'manually_credited'
      ? 'Confirm that you have already credited the displayed Player ID in KemerBet for this exact payment?'
      : 'Reject this verified CBE Bank payment after review? Confirm that the Player has not been credited for it.';
  if (!window.confirm(prompt)) return;
  receiverSmsOldBusy = true;
  button.disabled = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/cbe-bank-submitted-payments/' +
      encodeURIComponent(value.candidateId) + '/resolve', {
        method: 'POST', headers: manualPaymentHeaders(requestId),
        body: JSON.stringify({ decision: effectiveDecision, requestId, confirmed: true,
          ...(value.pauseReview && decision === 'approve'
            ? { playerAlreadyCredited: true } : {}) }),
      });
    if (!response.ok) throw new Error('cbe_bank_resolution');
    const payload = await response.json();
    if (payload?.resolution?.status !== effectiveDecision)
      throw new Error('cbe_bank_resolution');
    manualPaymentStatusFilter.value = decision === 'reject' ? 'rejected' : 'approved';
    setNotice(decision === 'approve'
      ? (value.pauseReview
        ? 'Earlier manual credit recorded. The customer message is queued.'
        : 'Approved. Credit Player ID ' + value.playerId + ' with ' + minorEtb(value.amountMinor) +
          ' ETB in KemerBet now. The customer message is queued.')
      : decision === 'manually_credited'
        ? 'Outside credit recorded. The customer message is queued.'
        : 'Rejection recorded. The customer message is queued.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('Decision status is uncertain. Refresh the submitted payments before trying again.');
  } finally {
    receiverSmsOldBusy = false;
    button.disabled = false;
    if (accessToken) await loadSubmittedPaymentViews(true);
  }
}

function renderCbeBankSubmittedPayment(value) {
  const card = document.createElement('article');
  card.className = 'request-card';
  const title = document.createElement('h3');
  title.textContent = 'CBE Bank · ' + (value.reference || value.referenceMasked);
  const facts = document.createElement('dl');
  facts.className = 'transaction-facts';
  transactionFact(facts,'Status',value.status === 'approved' ? 'Approved' :
    value.status === 'rejected' ? 'Rejected' : 'Pending');
  transactionFact(facts,'Details',value.statusDetail);
  transactionFact(facts,'Submitted',transactionDate(value.submittedAt));
  transactionFact(facts,'Payment time',value.paymentAt
    ? transactionDate(value.paymentAt) : 'Receipt not verified');
  transactionFact(facts,'Amount',value.amountMinor ? minorEtb(value.amountMinor) : 'Not verified');
  transactionFact(facts,'Receiving account',value.receiverAccount ||
    value.receiverAccountMasked || 'No receiving account confirmed');
  transactionFact(facts,'Player ID',value.playerId);
  if (value.completedAt) transactionFact(facts,'Completed',transactionDate(value.completedAt));
  card.append(title,facts);
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'secondary';
  copy.textContent = 'Copy Player ID';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(value.playerId);
      setNotice('Player ID copied.');
    } catch {
      setNotice('Could not copy the Player ID. Select the visible ID to copy it.');
    }
  });
  card.append(copy);
  if (value.status === 'pending' ||
      (value.status === 'rejected' &&
        ['payment_stale','source_unavailable'].includes(value.reviewReason))) {
    const note = document.createElement('p');
    note.className = 'request-meta';
    note.textContent = value.reviewReason === 'credit_stopped_before_action'
      ? (value.pauseReview
        ? 'Automatic credit stopped before action. Approve only if you already credited this exact Player and amount in KemerBet.'
        : 'Automatic credit stopped before KemerBet action. Review this exact FT and Player before choosing an outcome.')
      : value.reviewReason === 'owner_pause'
        ? (value.paymentAt
          ? 'Verified payment held from an Off period. Approve only if you already credited this exact Player and amount in KemerBet.'
          : 'Receipt lookup stopped for Owner review after an Off period. Check this exact FT and amount in CBE bank history. Approve only after crediting this Player in KemerBet.')
      : value.reviewReason === 'payment_stale'
        ? 'The bank receipt was verified, but the payment is outside the one-hour window. Automatic credit did not start. Check this FT and Player before choosing an outcome.'
        : value.reviewReason === 'settlement_failed'
          ? (canResolveCbeBankSettlementFailedPayment(value)
            ? 'The bank receipt was verified, but automatic credit did not start. Check this FT, receiving account, amount, and Player. Approve to reserve the FT and send the credited message, then credit this exact Player in KemerBet immediately. No automatic credit will run.'
            : 'The verified payment needs investigation. Do not manually credit the Player until its execution status is confirmed.')
        : value.reviewReason === 'settlement_failed_blocked'
          ? 'The verified payment needs investigation. Do not credit the Player or retry this FT until its execution status is confirmed.'
        : value.reviewReason === 'source_unavailable'
          ? 'The public CBE receipt is unavailable. Confirm the exact FT, amount, and displayed receiving account in your CBE bank history before choosing an outcome. Your decision stops automatic lookup and reserves the FT; after approval, credit the Player in KemerBet immediately.'
        : 'Pending does not mean automatic credit has stopped. Check the exact FT and execution status before any manual KemerBet credit.';
    card.append(note);
    if (canResolveCbeBankSettlementFailedPayment(value)) {
      card.append(cbeBankSettlementFailedForm(value));
    } else if (canResolveCbeBankUnavailablePayment(value)) {
      card.append(cbeBankUnavailableForm(value));
    } else if (canResolveCbeBankSubmittedPayment(value)) {
      const guidance = document.createElement('p');
      guidance.className = 'request-meta';
      guidance.textContent = value.pauseReview
        ? 'Approve records the KemerBet credit you already made and sends the customer a credited message. No automatic credit will run.'
        : 'Approve sends the customer a credited message. Immediately credit this Player ID in KemerBet afterward. Reject only after confirming the Player was not credited.';
      card.append(guidance);
      const actions = document.createElement('div');
      actions.className = 'request-actions';
      for (const [decision,label,className] of [
        ['approve','Approve','primary'],
        ['reject','Reject','danger'],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.textContent = label;
        button.addEventListener('click',() =>
          void resolveCbeBankStoppedPayment(value,decision,button));
        actions.append(button);
      }
      card.append(actions);
    }
  }
  return card;
}

function mergeSubmittedPaymentPages(walletPayments, bankPayments) {
  const combined = [
    ...walletPayments.map((value,index) => ({ kind: 'wallet', value, index })),
    ...bankPayments.map((value,index) => ({ kind: 'bank', value, index })),
  ];
  combined.sort((left,right) => {
    const timeOrder = Date.parse(right.value.submittedAt) - Date.parse(left.value.submittedAt);
    return timeOrder || (left.kind === right.kind
      ? left.index - right.index : left.kind === 'bank' ? -1 : 1);
  });
  const payments = combined.slice(0,25);
  return {
    payments,
    walletConsumed: payments.filter((item) => item.kind === 'wallet').length,
    bankConsumed: payments.filter((item) => item.kind === 'bank').length,
    hasMore: combined.length > 25 || walletPayments.length === 25 || bankPayments.length === 25,
  };
}

function validOnewinReviewCase(value) {
  return value && typeof value === 'object' &&
    typeof value.caseId === 'string' && value.caseId.length === 36 &&
    typeof value.candidateId === 'string' && value.candidateId.length === 36 &&
    typeof value.paymentSessionId === 'string' && value.paymentSessionId.length === 36 &&
    typeof value.userId === 'string' && /^[1-9][0-9]{0,14}$/.test(value.userId) &&
    ['telebirr','cbe_birr','cbe_bank'].includes(value.providerCode) &&
    typeof value.referenceMasked === 'string' && /^[*]{3}[A-Z0-9]{4}$/.test(value.referenceMasked) &&
    Number.isFinite(Date.parse(value.submittedAt)) &&
    Number.isFinite(Date.parse(value.paymentOccurredAt)) &&
    Number.isFinite(Date.parse(value.createdAt)) &&
    typeof value.paymentAmountMinor === 'string' && /^[1-9][0-9]*$/.test(value.paymentAmountMinor) &&
    ['open','awaiting_manual_credit'].includes(value.status) &&
    typeof value.reasonCode === 'string' && value.reasonCode.length <= 64 &&
    (value.attemptStatus === null || typeof value.attemptStatus === 'string') &&
    (value.finalActionFencedAt === null || Number.isFinite(Date.parse(value.finalActionFencedAt))) &&
    typeof value.canApprove === 'boolean' && typeof value.canReject === 'boolean' &&
    typeof value.canComplete === 'boolean' &&
    typeof value.canRecordFencedOutsideCredit === 'boolean' &&
    (!value.canRecordFencedOutsideCredit ||
      (value.status === 'open' && value.paymentClaimId !== null &&
       value.depositIntentId !== null && value.creditAttemptId !== null &&
       value.attemptStatus === 'review_required' &&
       value.finalActionFencedAt !== null && !value.canApprove &&
       !value.canReject && !value.canComplete)) &&
    (value.reviewNoticeStatus === null ||
      ['pending','leased','sent','unavailable','cancelled'].includes(value.reviewNoticeStatus));
}

function onewinReviewHeaders(requestId) {
  return { 'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'owner-onewin-review-v1',
    'x-idempotency-key': requestId };
}

async function decideOnewinReviewCase(value, decision) {
  if (!accessToken || onewinPaymentReviewsBusy || value.status !== 'open' ||
      (decision === 'approve' ? !value.canApprove : !value.canReject)) return;
  const amount = minorEtb(value.paymentAmountMinor);
  const prompt = decision === 'approve'
    ? 'Approve this verified payment for 1win User ID ' + value.userId + ' (' + amount +
      ')? Approval reserves the payment. You must then credit this exact User ID and amount in 1win manually and record completion. No completed-deposit notice is sent yet.'
    : 'Reject this verified payment for 1win User ID ' + value.userId + ' (' + amount +
      ')? Confirm no 1win credit was made and no automatic credit is unresolved.';
  if (!window.confirm(prompt)) return;
  onewinPaymentReviewsBusy = true;
  const requestId = crypto.randomUUID();
  const reason = decision === 'reject'
    ? 'Owner rejected this payment after confirming no 1win credit was made.' : null;
  try {
    const response = await ownerRequest('/v1/owner/onewin-payment-reviews/' +
      encodeURIComponent(value.caseId) + '/decision', {
        method: 'POST', headers: onewinReviewHeaders(requestId),
        body: JSON.stringify({ decision, reason, requestId, confirmed: true }),
      });
    if (!response.ok) throw new Error('onewin_decision');
    const payload = await response.json();
    if (payload?.decision?.caseId !== value.caseId ||
        payload.decision.status !== (decision === 'approve'
          ? 'awaiting_manual_credit' : 'resolved')) throw new Error('onewin_decision');
    setNotice(decision === 'approve'
      ? 'Approved. Credit 1win User ID ' + value.userId + ' with ' + amount +
        ' manually now, then mark manually credited. The customer has not received a deposit-complete notice.'
      : '1win payment rejection recorded.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('1win decision status is uncertain. Refresh 1win reviews before any manual credit or retry.');
  } finally {
    onewinPaymentReviewsBusy = false;
    if (accessToken) await loadOnewinPaymentReviews(true);
  }
}

async function completeOnewinManualCredit(value, confirmation) {
  if (!accessToken || onewinPaymentReviewsBusy ||
      value.status !== 'awaiting_manual_credit' || !value.canComplete ||
      !confirmation.checked) return;
  if (!window.confirm('Record that you manually credited 1win User ID ' + value.userId +
      ' with ' + minorEtb(value.paymentAmountMinor) +
      ' and verified the 1win credit? This queues the customer deposit-complete notice.')) return;
  onewinPaymentReviewsBusy = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/onewin-payment-reviews/' +
      encodeURIComponent(value.caseId) + '/complete', {
        method: 'POST', headers: onewinReviewHeaders(requestId),
        body: JSON.stringify({ playerCreditedConfirmed: true, requestId }),
      });
    if (!response.ok) throw new Error('onewin_manual_credit');
    const payload = await response.json();
    if (payload?.completed?.caseId !== value.caseId ||
        payload.completed.status !== 'resolved') throw new Error('onewin_manual_credit');
    setNotice('Manual 1win credit recorded. The deposit-complete notice is queued.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('1win manual-credit recording is uncertain. Refresh 1win reviews and check the case before trying again. Do not credit this User ID twice.');
  } finally {
    onewinPaymentReviewsBusy = false;
    if (accessToken) await loadOnewinPaymentReviews(true);
  }
}

async function recordOnewinFencedOutsideCredit(value, credited, reviewed) {
  if (!accessToken || onewinPaymentReviewsBusy ||
      value.status !== 'open' || !value.canRecordFencedOutsideCredit ||
      !credited.checked || !reviewed.checked) return;
  const amount = minorEtb(value.paymentAmountMinor);
  if (!window.confirm('Record that 1win User ID ' + value.userId +
      ' has been credited with ' + amount + ' after checking the earlier attempt in 1win history? If it was not credited, first credit this exact User ID and amount manually. This does not submit another 1win API deposit.')) return;
  onewinPaymentReviewsBusy = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/onewin-payment-reviews/' +
      encodeURIComponent(value.caseId) + '/record-fenced-outside-credit', {
        method: 'POST', headers: onewinReviewHeaders(requestId),
        body: JSON.stringify({ playerCreditedConfirmed: true,
          originalAttemptReviewed: true, requestId }),
      });
    if (!response.ok) throw new Error('onewin_fenced_outside_credit');
    const payload = await response.json();
    if (payload?.recorded?.caseId !== value.caseId ||
        payload.recorded.status !== 'resolved') throw new Error('onewin_fenced_outside_credit');
    setNotice('Reviewed 1win credit recorded. The customer deposit-complete notice is queued. The original API outcome remains in the audit record.');
  } catch (error) {
    if (!isSignedOutError(error))
      setNotice('1win reviewed-credit record is uncertain. Refresh 1win reviews and check this case before trying again. Do not credit this User ID twice.');
  } finally {
    onewinPaymentReviewsBusy = false;
    if (accessToken) await loadOnewinPaymentReviews(true);
  }
}

function renderOnewinReviewCase(value) {
  const card = document.createElement('article');
  card.className = 'request-card';
  const rejectedUserId = value.reasonCode === 'correction_unresolved' ||
    value.attemptStatus === 'invalid_user_id';
  const title = document.createElement('h3');
  title.textContent = '1win · ' + (value.providerCode === 'telebirr' ? 'TeleBirr' :
    value.providerCode === 'cbe_birr' ? 'CBE Birr' : 'CBE Bank') + ' · ' + value.referenceMasked;
  const facts = document.createElement('dl');
  facts.className = 'transaction-facts';
  transactionFact(facts,'Status',value.status === 'awaiting_manual_credit'
    ? 'Awaiting manual 1win credit' : 'Owner review');
  transactionFact(facts,rejectedUserId ? 'Rejected 1win User ID' : '1win User ID',value.userId);
  transactionFact(facts,'Amount',minorEtb(value.paymentAmountMinor));
  transactionFact(facts,'Payment time',transactionDate(value.paymentOccurredAt));
  transactionFact(facts,'Submitted',transactionDate(value.submittedAt));
  transactionFact(facts,'Review reason',value.reasonCode.replaceAll('_',' '));
  transactionFact(facts,'Payment claim',value.paymentClaimId ? 'Recorded' : 'Not recorded');
  transactionFact(facts,'1win credit attempt',value.attemptStatus
    ? value.attemptStatus.replaceAll('_',' ') : 'No attempt');
  transactionFact(facts,'Final action fence',value.finalActionFencedAt ? 'Set' : 'Not set');
  transactionFact(facts,'Customer review notice',
    value.reviewNoticeStatus === 'sent' ? 'Sent' :
    value.reviewNoticeStatus === 'pending' || value.reviewNoticeStatus === 'leased'
      ? 'Pending delivery' :
    value.reviewNoticeStatus === 'unavailable' ? 'Delivery unavailable' :
    value.reviewNoticeStatus === 'cancelled' ? 'Cancelled' : 'Not queued');
  card.append(title,facts);
  if (value.reviewNoticeStatus === 'unavailable') {
    const warning = document.createElement('p');
    warning.className = 'pilot-warning';
    warning.setAttribute('role','alert');
    warning.textContent = 'The review notice could not be delivered to this customer. Contact the customer through an authorized support channel.';
    card.append(warning);
  }
  const guidance = document.createElement('p');
  guidance.className = 'request-meta';
  guidance.textContent = rejectedUserId
    ? '1win rejected the displayed User ID and made no credit for this exact attempt. The verified payment remains reserved. Ask the customer to confirm a corrected 1win User ID twice. Do not credit the rejected ID or submit another deposit from this case; keep it open for guarded correction or reviewed outside resolution.'
    : value.finalActionFencedAt
    ? value.canRecordFencedOutsideCredit
      ? 'The earlier automatic 1win action remains unconfirmed. Check the exact User ID and amount in 1win history. If it was credited, record that result. Only if you can confirm it was not credited, manually credit it once, then record the result. If the result is unclear, leave this case open. This action does not submit another deposit.'
      : 'A 1win credit action was fenced. Check its provider outcome before any manual credit.'
    : value.status === 'awaiting_manual_credit'
      ? value.canComplete
        ? 'Approval is recorded, but the deposit is not complete. Credit this exact 1win User ID and amount, then record manual completion.'
        : 'Approval is recorded, but the deposit is not complete. The manual completion control is unavailable; check this case before any further action.'
      : 'This review is read only while the protected 1win decision control is being prepared.';
  card.append(guidance);
  if (value.status === 'open' && !rejectedUserId &&
      (value.canApprove || value.canReject)) {
    const actions = document.createElement('div');
    actions.className = 'request-actions';
    if (value.canApprove) {
      const approve = document.createElement('button');
      approve.type = 'button';
      approve.className = 'primary';
      approve.textContent = 'Approve';
      approve.addEventListener('click', () => void decideOnewinReviewCase(value,'approve'));
      actions.append(approve);
    }
    if (value.canReject) {
      const reject = document.createElement('button');
      reject.type = 'button';
      reject.className = 'danger';
      reject.textContent = 'Reject';
      reject.addEventListener('click', () => void decideOnewinReviewCase(value,'reject'));
      actions.append(reject);
    }
    card.append(actions);
  }
  if (value.status === 'awaiting_manual_credit' && value.canComplete && !rejectedUserId) {
    const form = document.createElement('form');
    form.className = 'manual-completion-form';
    const label = document.createElement('label');
    label.className = 'confirmation-row';
    const confirmation = document.createElement('input');
    confirmation.type = 'checkbox';
    const text = document.createElement('span');
    text.textContent = 'I manually credited this exact 1win User ID and amount and verified the credit.';
    label.append(confirmation,text);
    const complete = document.createElement('button');
    complete.type = 'submit';
    complete.textContent = 'Mark manually credited';
    form.append(label,complete);
    form.addEventListener('submit',(event) => {
      event.preventDefault();
      void completeOnewinManualCredit(value,confirmation);
    });
    card.append(form);
  }
  if (value.status === 'open' && value.canRecordFencedOutsideCredit && !rejectedUserId) {
    const form = document.createElement('form');
    form.className = 'manual-completion-form';
    const creditedLabel = document.createElement('label');
    creditedLabel.className = 'confirmation-row';
    const credited = document.createElement('input');
    credited.type = 'checkbox';
    const creditedText = document.createElement('span');
    creditedText.textContent = 'I confirmed this exact 1win User ID and amount are credited, either by the original attempt or one manual credit.';
    creditedLabel.append(credited,creditedText);
    const reviewedLabel = document.createElement('label');
    reviewedLabel.className = 'confirmation-row';
    const reviewed = document.createElement('input');
    reviewed.type = 'checkbox';
    const reviewedText = document.createElement('span');
    reviewedText.textContent = 'I checked the earlier 1win attempt and history for a possible duplicate credit.';
    reviewedLabel.append(reviewed,reviewedText);
    const record = document.createElement('button');
    record.type = 'submit';
    record.textContent = 'Record credit after review';
    form.append(creditedLabel,reviewedLabel,record);
    form.addEventListener('submit',(event) => {
      event.preventDefault();
      void recordOnewinFencedOutsideCredit(value,credited,reviewed);
    });
    card.append(form);
  }
  return card;
}

async function loadOnewinPaymentReviews(reset) {
  if (!accessToken) return;
  const generation = ownerAuthGeneration;
  const loadGeneration = ++onewinPaymentReviewsLoadGeneration;
  if (reset) {
    onewinPaymentReviewsOffset = 0;
    onewinPaymentReviewsList.replaceChildren();
    onewinPaymentReviewsMore.hidden = true;
  }
  onewinPaymentReviewsRefresh.disabled = true;
  onewinPaymentReviewsMore.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/onewin-payment-reviews?limit=25&offset=' +
      onewinPaymentReviewsOffset, { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('onewin_reviews');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.cases) || payload.cases.length > 25 ||
      !payload.cases.every(validOnewinReviewCase)) throw new Error('onewin_reviews');
    if (generation !== ownerAuthGeneration ||
        loadGeneration !== onewinPaymentReviewsLoadGeneration || !accessToken) return;
    onewinPaymentReviews.hidden = false;
    for (const review of payload.cases)
      onewinPaymentReviewsList.append(renderOnewinReviewCase(review));
    onewinPaymentReviewsOffset += payload.cases.length;
    onewinPaymentReviewsMore.hidden = payload.cases.length < 25;
    onewinPaymentReviewsStatus.textContent = onewinPaymentReviewsOffset
      ? 'Showing ' + onewinPaymentReviewsOffset + ' 1win review case(s).'
      : 'No 1win payment reviews.';
  } catch (error) {
    if (generation === ownerAuthGeneration &&
        loadGeneration === onewinPaymentReviewsLoadGeneration && !isSignedOutError(error)) {
      if (onewinPaymentReviewsOffset === 0) onewinPaymentReviews.hidden = true;
      else onewinPaymentReviewsStatus.textContent =
        '1win reviews could not be loaded completely. Refresh to try again.';
    }
  } finally {
    if (generation === ownerAuthGeneration &&
        loadGeneration === onewinPaymentReviewsLoadGeneration) {
      onewinPaymentReviewsRefresh.disabled = false;
      onewinPaymentReviewsMore.disabled = false;
    }
  }
}

async function fetchSubmittedPaymentPage(path, status, validPayment) {
  const response = await ownerRequest(path, { method: 'GET', headers: {} });
  if (!response.ok) throw new Error('submitted_payments');
  const payload = await response.json();
  if (!payload || !Array.isArray(payload.payments) || payload.payments.length > 25 ||
      !payload.payments.every(validPayment) ||
      payload.payments.some((value) => value.status !== status))
    throw new Error('submitted_payments');
  return payload.payments;
}

async function loadSubmittedPaymentViews(reset) {
  if (!accessToken) return;
  const generation = ownerAuthGeneration;
  const loadGeneration = ++receiverSmsOldLoadGeneration;
  const status = manualPaymentStatusFilter.value;
  if (reset) {
    receiverSmsOldList.replaceChildren();
    manualPaymentOffset = 0;
    cbeBankSubmittedOffset = 0;
    submittedPaymentShown = 0;
    manualPaymentMore.hidden = true;
    receiverSmsOldBadge.hidden = true;
  }
  const walletOffset = manualPaymentOffset;
  const bankOffset = cbeBankSubmittedOffset;
  receiverSmsOldRefresh.disabled = true;
  manualPaymentMore.disabled = true;
  receiverSmsOldStatus.textContent = 'Loading submitted payments…';
  try {
    let receiverAccountsUnavailable = false;
    const receiverAccounts = status === 'pending' || status === 'rejected'
      ? refreshManualReceiverAccounts().catch(() => {
          manualReceiverAccounts = [];
          receiverAccountsUnavailable = true;
        }) : Promise.resolve();
    const [walletResult,bankResult] = await Promise.allSettled([
      fetchSubmittedPaymentPage('/v1/owner/submitted-payments?status=' +
        encodeURIComponent(status) + '&limit=25&offset=' + walletOffset,
        status,validManualPaymentCase),
      fetchSubmittedPaymentPage('/v1/owner/cbe-bank-submitted-payments?status=' +
        encodeURIComponent(status) + '&limit=25&offset=' + bankOffset,
        status,validCbeBankSubmittedPayment),
    ]);
    await receiverAccounts;
    if (walletResult.status === 'rejected' && bankResult.status === 'rejected')
      throw new Error('submitted_payments');
    if (generation !== ownerAuthGeneration || loadGeneration !== receiverSmsOldLoadGeneration ||
        !accessToken || manualPaymentStatusFilter.value !== status) return;
    const walletUnavailable = walletResult.status === 'rejected';
    const bankUnavailable = bankResult.status === 'rejected';
    if (!reset && (walletUnavailable || bankUnavailable)) {
      receiverSmsOldStatus.textContent =
        'Older payments could not be loaded completely. Try Show older payments again.';
      return;
    }
    const page = mergeSubmittedPaymentPages(
      walletUnavailable ? [] : walletResult.value,
      bankUnavailable ? [] : bankResult.value,
    );
    for (const item of page.payments)
      receiverSmsOldList.append(item.kind === 'bank'
        ? renderCbeBankSubmittedPayment(item.value)
        : renderManualPaymentCase(item.value));
    manualPaymentOffset += page.walletConsumed;
    cbeBankSubmittedOffset += page.bankConsumed;
    submittedPaymentShown += page.payments.length;
    manualPaymentMore.hidden = walletUnavailable || bankUnavailable || !page.hasMore;
    receiverSmsOldBadge.hidden = status !== 'pending' || submittedPaymentShown === 0;
    receiverSmsOldBadge.textContent = submittedPaymentShown + ' shown';
    receiverSmsOldStatus.textContent = submittedPaymentShown === 0
      ? (walletUnavailable || bankUnavailable
        ? 'No payments from the available method in this view.'
        : 'No submitted payments in this view.')
      : 'Showing ' + submittedPaymentShown + ' submitted payment(s).';
    if (walletUnavailable || bankUnavailable)
      receiverSmsOldStatus.textContent += ' This list is incomplete: ' +
        (walletUnavailable ? 'TeleBirr and CBE Birr' : 'CBE Bank') +
        ' payments are unavailable. Refresh to try again.';
    if (receiverAccountsUnavailable)
      receiverSmsOldStatus.textContent +=
        ' Receiver accounts are unavailable; manual approval requiring an account cannot proceed.';
  } catch (error) {
    if (generation === ownerAuthGeneration && loadGeneration === receiverSmsOldLoadGeneration &&
        !isSignedOutError(error))
      receiverSmsOldStatus.textContent = 'Submitted payments are unavailable. Refresh to try again.';
  } finally {
    if (generation === ownerAuthGeneration && loadGeneration === receiverSmsOldLoadGeneration) {
      receiverSmsOldRefresh.disabled = false;
      manualPaymentMore.disabled = false;
    }
  }
}

function setCbeBankManualHistoryOpen(open) {
  cbeBankManualHistory.hidden = !open;
  cbeBankManualHistoryToggle.setAttribute('aria-expanded', String(open));
  cbeBankManualHistoryToggle.textContent = open
    ? 'Hide manually credited CBE Bank payments'
    : 'See manually credited CBE Bank payments';
  if (!open) {
    cbeBankManualLoadGeneration += 1;
    cbeBankManualRefresh.disabled = false;
  }
}

async function loadCbeBankManualCredits() {
  if (!accessToken || cbeBankManualHistory.hidden) return;
  const generation = ownerAuthGeneration;
  const loadGeneration = ++cbeBankManualLoadGeneration;
  cbeBankManualRefresh.disabled = true;
  cbeBankManualStatus.textContent = 'Loading manual CBE Bank credits…';
  try {
    const response = await ownerRequest('/v1/owner/cbe-bank-manual-credits?limit=25', {
      method: 'GET', headers: {},
    });
    if (!response.ok) throw new Error('cbe_bank_manual_credits');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.credits) || payload.credits.length > 25 ||
        !payload.credits.every((item) => item && typeof item === 'object' &&
          typeof item.creditId === 'string' &&
          /^\\*{3}[A-Z0-9]{4}$/.test(item.referenceMasked) &&
          (item.reference === undefined || /^FT[A-Z0-9]{10}$/.test(item.reference)) &&
          Number.isFinite(Date.parse(item.recordedAt))))
      throw new Error('cbe_bank_manual_credits');
    if (generation !== ownerAuthGeneration || loadGeneration !== cbeBankManualLoadGeneration ||
        cbeBankManualHistory.hidden || !accessToken) return;
    cbeBankManualList.replaceChildren();
    for (const item of payload.credits) {
      const card = document.createElement('div');
      card.className = 'request-card';
      const title = document.createElement('h3');
      title.textContent = 'CBE Bank · ' + (item.reference || item.referenceMasked);
      const details = document.createElement('p');
      details.className = 'request-meta';
      details.textContent = 'Manually credited outside FetanAgent · Recorded: ' +
        new Date(item.recordedAt).toLocaleString();
      card.append(title,details);
      cbeBankManualList.append(card);
    }
    cbeBankManualStatus.textContent = payload.credits.length
      ? 'Showing ' + payload.credits.length + ' recent manual CBE Bank credit(s), up to 25.'
      : 'No CBE Bank credits have been recorded manually.';
  } catch (error) {
    if (generation === ownerAuthGeneration && loadGeneration === cbeBankManualLoadGeneration &&
        !cbeBankManualHistory.hidden && !isSignedOutError(error))
      cbeBankManualStatus.textContent = 'Manual CBE Bank credits are unavailable. Refresh to try again.';
  } finally {
    if (generation === ownerAuthGeneration && loadGeneration === cbeBankManualLoadGeneration)
      cbeBankManualRefresh.disabled = false;
  }
}

async function submitCbeBankManualCredit(event) {
  event.preventDefault();
  if (!accessToken || cbeBankManualBusy) return;
  const reference = cbeBankManualForm.elements.reference.value.trim().toUpperCase();
  if (!/^FT[A-Z0-9]{10}$/.test(reference)) {
    setNotice('Enter a valid 12-character CBE Bank FT transaction ID.');
    return;
  }
  const message = 'Confirm you have already credited the payment for FT ' + reference +
    ' outside FetanAgent? Only a never-submitted FT can be marked. This permanently blocks automatic reuse. No bot message will be sent.';
  if (!window.confirm(message)) return;
  const generation = ownerAuthGeneration;
  cbeBankManualBusy = true;
  cbeBankManualSubmit.disabled = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/cbe-bank-manual-credits', {
      method: 'POST', headers: manualPaymentHeaders(requestId),
      body: JSON.stringify({ requestId, reference, outsideCreditConfirmed: true }),
    });
    if (generation !== ownerAuthGeneration || !accessToken) return;
    if (response.status === 409) {
      setNotice('This FT was already submitted or recorded. Check its existing status before any action.');
      return;
    }
    if (!response.ok) throw new Error('cbe_bank_manual_credit');
    const payload = await response.json();
    if (generation !== ownerAuthGeneration || !accessToken) return;
    if (!payload?.recorded || payload.recorded.status !== 'manually_credited')
      throw new Error('cbe_bank_manual_credit');
    cbeBankManualForm.reset();
    setNotice('CBE Bank manual credit recorded. This FT cannot be credited again.');
  } catch (error) {
    if (generation === ownerAuthGeneration && !isSignedOutError(error))
      setNotice('The record could not be confirmed. Refresh the list before trying again.');
  } finally {
    if (generation === ownerAuthGeneration) {
      cbeBankManualBusy = false;
      if (accessToken && !cbeBankManualHistory.hidden) await loadCbeBankManualCredits();
      if (generation === ownerAuthGeneration) cbeBankManualSubmit.disabled = false;
    }
  }
}

function validSmsInboxPayment(value) {
  return value && typeof value === 'object' &&
    typeof value.paymentEventId === 'string' && value.paymentEventId.length === 36 &&
    ['telebirr','cbe_birr'].includes(value.providerCode) &&
    Number.isFinite(Date.parse(value.paymentAt)) &&
    Number.isFinite(Date.parse(value.receivedAt)) &&
    typeof value.amountMinor === 'string' && Number.isSafeInteger(Number(value.amountMinor)) &&
    typeof value.receiverAccountMasked === 'string' &&
    (value.receiverAccount === undefined ||
      (typeof value.receiverAccount === 'string' && /^[0-9]{9,24}$/.test(value.receiverAccount) &&
        value.receiverAccount.endsWith(value.receiverAccountMasked.slice(-4)))) &&
    typeof value.receiverHolderName === 'string' &&
    (value.referenceMasked === null || typeof value.referenceMasked === 'string') &&
    (value.reference === undefined || value.reference === null ||
      (typeof value.reference === 'string' && /^[A-Z0-9]{8,32}$/.test(value.reference))) &&
    (value.playerMasked === null || typeof value.playerMasked === 'string') &&
    (value.playerId === undefined || value.playerId === null ||
      (typeof value.playerId === 'string' &&
        /^[^\s\u0000-\u001f\u007f]{1,64}$/.test(value.playerId))) &&
    typeof value.status === 'string' &&
    typeof value.canMarkManuallyCredited === 'boolean';
}

function validSystemOverview(value) {
  const modes = ['disabled', 'dry_run', 'live', null];
  const readiness = ['ready','provider_unavailable','receiver_missing',
    'receiver_not_protected','payments_paused','sms_route_paused',
    'verification_paused','credit_worker_offline','credit_worker_paused',
    'phone_not_paired','new_receiver_sms_not_seen'];
  const validTime = (time) => time === null ||
    (typeof time === 'string' && Number.isFinite(Date.parse(time)));
  const methods = value?.paymentMethods;
  return value && typeof value === 'object' &&
    modes.includes(value.paymentVerificationMode) &&
    modes.includes(value.depositExecutionMode) &&
    modes.includes(value.telebirrReceiptLookupMode) &&
    Array.isArray(methods) && methods.length === 2 &&
    methods[0]?.providerCode === 'cbe_birr' &&
    methods[1]?.providerCode === 'telebirr' &&
    methods.every((method) => method && typeof method === 'object' &&
      Object.keys(method).sort().join(',') === 'ownerEnabled,providerCode,readiness' &&
      typeof method.ownerEnabled === 'boolean' && readiness.includes(method.readiness)) &&
    validTime(value.telebirrSmsLastReceivedAt) &&
    validTime(value.cbeSmsLastReceivedAt) &&
    validTime(value.routineCompanionLastSeenAt) &&
    validTime(value.oldestReadyDepositJobAt) &&
    validTime(value.oldestPendingPlayerValidationAt) &&
    ['openDepositJobs','readyDepositJobs','leasedDepositJobs',
      'overdueLeasedDepositJobs','deadDepositJobs','awaitingManualCredits',
      'pendingPlayerValidations'].every((key) =>
      Number.isSafeInteger(value[key]) && value[key] >= 0) &&
    value.readyDepositJobs + value.leasedDepositJobs <= value.openDepositJobs &&
    value.overdueLeasedDepositJobs <= value.leasedDepositJobs &&
    (value.readyDepositJobs > 0) === (value.oldestReadyDepositJobAt !== null) &&
    (value.pendingPlayerValidations > 0) ===
      (value.oldestPendingPlayerValidationAt !== null) &&
    typeof value.checkedAt === 'string' && Number.isFinite(Date.parse(value.checkedAt));
}

function systemOverviewFact(label, detail) {
  const item = document.createElement('div');
  const term = document.createElement('dt');
  const value = document.createElement('dd');
  term.textContent = label;
  value.textContent = detail;
  item.append(term,value);
  systemOverviewFacts.append(item);
}

function renderOwnerAlerts() {
  syncRoutineCompanionOverview();
  systemOverviewAlerts.replaceChildren();
  systemOverviewPauses.textContent = '';
  const value = latestSystemOverview;
  if (!value) {
    systemOverviewAttention.textContent = accessToken
      ? 'Operational status could not be checked. Refresh to try again.'
      : 'Sign in to check work that needs attention.';
    return;
  }
  const alerts = [];
  const add = (title, detail, severity, since, view, section, action) =>
    alerts.push({ title, detail, severity, since, view, section, action });
  const settingsKnown = value.paymentVerificationMode !== null &&
    value.depositExecutionMode !== null;
  const depositsLive = value.paymentVerificationMode === 'live' &&
    value.depositExecutionMode === 'live';
  const depositsAccepting = depositsLive && latestHomeDepositAvailability?.enabled !== false;
  const paused = [];
  if (!settingsKnown) {
    add('Deposit settings cannot be confirmed',
      'A required payment setting is missing. Check the processing policy before accepting deposits.',
      'critical', null, 'system', 'routine-processing-title', 'Open System');
  } else if (!depositsLive) {
    paused.push('Deposit processing is paused by the current settings');
  }
  if (latestHomeDepositAvailability?.enabled === false)
    paused.push('New deposits paused by Owner');
  const methodLabels = { telebirr: 'TeleBirr', cbe_birr: 'CBE Birr' };
  const methodReasons = {
    provider_unavailable: 'The payment provider is unavailable.',
    receiver_missing: 'No active receiving account is configured.',
    receiver_not_protected: 'The receiving account needs protection review.',
    phone_not_paired: 'The receiving phone is not paired for this account.',
    new_receiver_sms_not_seen: 'The new receiving account has not recorded a signed SMS yet.',
  };
  const methodPauseReasons = ['payments_paused','sms_route_paused',
    'verification_paused','credit_worker_paused'];
  const offlineMethods = value.paymentMethods.filter((method) =>
    depositsAccepting && method.ownerEnabled && method.readiness === 'credit_worker_offline');
  if (offlineMethods.length > 0) {
    add('Automatic credit worker is offline',
      offlineMethods.map((method) => methodLabels[method.providerCode]).join(' and ') +
        ' deposits cannot be processed automatically. Check the processing service.',
      'critical', null, 'system', 'routine-processing-title', 'Open System');
  }
  for (const method of value.paymentMethods) {
    const label = methodLabels[method.providerCode];
    if (!method.ownerEnabled) {
      paused.push(label + ' is off by Owner setting');
    } else if (!depositsAccepting || methodPauseReasons.includes(method.readiness)) {
      paused.push(label + ' is paused by current settings');
    } else if (method.readiness !== 'ready' &&
        method.readiness !== 'credit_worker_offline') {
      add(label + ' deposits need attention',
        methodReasons[method.readiness] || 'This payment method is not ready.',
        'critical', null, 'methods', 'payment-methods-title', 'Open payment methods');
    }
  }
  systemOverviewPauses.textContent = paused.length > 0 ? paused.join(' · ') + '.' : '';
  if (value.overdueLeasedDepositJobs > 0) {
    add('Deposit execution needs investigation',
      value.overdueLeasedDepositJobs + ' deposit execution lease(s) are overdue. ' +
        'Check the exact payment outcome before any manual credit.',
      'critical', null, 'submitted', 'receiver-sms-old-title', 'Open payments');
  }
  if (value.deadDepositJobs > 0) {
    add('Stopped deposit jobs',
      value.deadDepositJobs + ' deposit job(s) stopped without a confirmed automatic credit. ' +
        'Review the payment before taking action.',
      'critical', null, 'submitted', 'receiver-sms-old-title', 'Open payments');
  }
  if (value.awaitingManualCredits > 0) {
    add('Manual credit follow-up',
      value.awaitingManualCredits + ' payment(s) await Owner confirmation of an outside credit.',
      'warning', null, 'submitted', 'receiver-sms-old-title', 'Open payments');
  }
  const readyAge = value.oldestReadyDepositJobAt === null ? 0 :
    Date.parse(value.checkedAt) - Date.parse(value.oldestReadyDepositJobAt);
  if (depositsLive && value.readyDepositJobs > 0 && value.leasedDepositJobs === 0 &&
      readyAge >= 120_000) {
    add('Deposit queue is delayed',
      value.readyDepositJobs + ' ready payment(s) are waiting, with no deposit currently leased. ' +
        'Check the Companion and processing policy.',
      'warning', value.oldestReadyDepositJobAt,
      'advanced', 'kemerbet-companion-title', 'Open Companion');
  }
  const validationAge = value.oldestPendingPlayerValidationAt === null ? 0 :
    Date.parse(value.checkedAt) - Date.parse(value.oldestPendingPlayerValidationAt);
  if (value.pendingPlayerValidations > 0 && validationAge >= 300_000) {
    add('Player ID checks are delayed',
      value.pendingPlayerValidations + ' Player ID check(s) are pending. ' +
        'Credits take the Companion queue first; check its connection and KemerBet session.',
      'warning', value.oldestPendingPlayerValidationAt,
      'advanced', 'kemerbet-companion-title', 'Open Companion');
  }
  if ((depositsLive || value.pendingPlayerValidations > 0) &&
      value.leasedDepositJobs === 0) {
    const lastSeen = value.routineCompanionLastSeenAt;
    const lastSeenAge = lastSeen === null ? Infinity :
      Date.parse(value.checkedAt) - Date.parse(lastSeen);
    if (lastSeenAge >= 120_000) {
      add('Automatic Companion check-in is missing',
        'No authenticated routine request in the past two minutes. Deposits and Player ID ' +
          'checks may be delayed. Check the Companion window and KemerBet sign-in.',
        'warning', lastSeen,
        'advanced', 'kemerbet-companion-title', 'Open Companion');
    }
  }
  if (depositsAccepting && latestDeviceHealth &&
      !['active','checking'].includes(latestDeviceHealth.companion?.state)) {
    add('KemerBet sign-in needs a check',
      latestDeviceHealth?.companion?.state === 'signed_out'
        ? 'The Companion reports that KemerBet sign-in is needed.'
        : 'No fresh verified Companion KemerBet sign-in report is available.',
      'warning', latestDeviceHealth?.companion?.reportedAt || null,
      'system', 'kemerbet-signin-title', 'Open KemerBet sign-in');
  }
  if (depositsAccepting && latestDeviceHealth && latestDeviceHealth.receiverPhone?.state !== 'active') {
    add('Receiver SMS phone needs a check',
      latestDeviceHealth?.receiverPhone?.state === 'attention'
        ? 'The paired phone reports an SMS verifier problem.'
        : 'No fresh paired-phone SMS verifier report is available.',
      'warning', latestDeviceHealth?.receiverPhone?.reportedAt || null,
      'system', 'routine-processing-title', 'Open receiver phone');
  }
  alerts.sort((a, b) => (a.severity === 'critical' ? -1 : 1) -
    (b.severity === 'critical' ? -1 : 1));
  for (const alert of alerts) {
    const card = document.createElement('article');
    card.className = 'owner-alert';
    card.dataset.severity = alert.severity;
    const title = document.createElement('h3');
    title.textContent = alert.title;
    const detail = document.createElement('p');
    detail.textContent = alert.detail;
    card.append(title, detail);
    const evidenceTime = document.createElement('p');
    evidenceTime.className = 'request-meta';
    evidenceTime.textContent = (alert.since ? 'Evidence from ' : 'Detected at check ') +
      transactionDate(alert.since || value.checkedAt) + ' · Ethiopia time';
    card.append(evidenceTime);
    const button = document.createElement('button');
    button.className = 'secondary';
    button.type = 'button';
    button.textContent = alert.action;
    button.addEventListener('click', () => openOwnerControl(alert.view, alert.section));
    card.append(button);
    systemOverviewAlerts.append(card);
  }
  systemOverviewAttention.textContent = alerts.length > 0
    ? alerts.length + (alerts.length === 1 ? ' issue needs' : ' issues need') +
        ' Owner attention. Alerts clear when the next check confirms recovery.'
    : 'No issues detected in monitored work.';
}

function validReportCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validReportMinor(value) {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,23})$/u.test(value);
}

function validBusinessPeriod(value) {
  return value && typeof value === 'object' &&
    validReportCount(value.newUsers) &&
    validReportCount(value.automaticCredits) &&
    validReportMinor(value.automaticAmountMinor) &&
    validReportCount(value.manualRecords) &&
    validReportMinor(value.manualRecordedAmountMinor);
}

function validBusinessMetrics(value) {
  return value && typeof value === 'object' &&
    value.timeZone === 'Africa/Addis_Ababa' &&
    typeof value.checkedAt === 'string' && Number.isFinite(Date.parse(value.checkedAt)) &&
    validReportCount(value.registeredUsers) &&
    ['today', 'week', 'month'].every((period) => validBusinessPeriod(value[period])) &&
    value.today.newUsers <= value.week.newUsers &&
    value.today.newUsers <= value.month.newUsers &&
    value.month.newUsers <= value.registeredUsers;
}

function reportEtb(minor) {
  const amount = BigInt(minor);
  const whole = (amount / 100n).toLocaleString('en-US');
  const cents = String(amount % 100n).padStart(2, '0');
  return whole + '.' + cents + ' ETB';
}

function businessFact(label, value) {
  const item = document.createElement('div');
  transactionFact(item, label, value);
  businessMetricsFacts.append(item);
}

function renderBusinessMetrics() {
  businessPeriodButtons.forEach((button, index) => {
    const selected = ['today', 'week', 'month'][index] === selectedBusinessPeriod;
    button.setAttribute?.('aria-pressed', selected ? 'true' : 'false');
    button.dataset.active = selected ? 'true' : 'false';
  });
  if (!latestBusinessMetrics) return;
  const value = latestBusinessMetrics[selectedBusinessPeriod];
  businessMetricsFacts.replaceChildren();
  businessFact('Registered bot users', latestBusinessMetrics.registeredUsers.toLocaleString('en-US'));
  businessFact('New users', value.newUsers.toLocaleString('en-US'));
  businessFact('Confirmed automatic credits', value.automaticCredits.toLocaleString('en-US'));
  businessFact('Automatically credited', reportEtb(value.automaticAmountMinor));
  businessMetricsManual.textContent = 'Owner-recorded manual-credit cases: ' +
    value.manualRecords.toLocaleString('en-US') + ' records · ' +
    reportEtb(value.manualRecordedAmountMinor) +
    '. These recorded outcomes can include outside resolutions and are excluded from confirmed automatic totals.';
  businessMetricsStatus.textContent = 'Checked ' + transactionDate(latestBusinessMetrics.checkedAt) +
    ' · Ethiopia time. Week starts Monday.';
}

async function loadBusinessMetrics() {
  if (!accessToken) return;
  const generation = ownerAuthGeneration;
  const loadGeneration = ++businessMetricsLoadGeneration;
  businessMetricsRefresh.disabled = true;
  businessMetricsStatus.textContent = 'Loading activity…';
  try {
    const response = await ownerRequest('/v1/owner/business-metrics', { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('business_metrics');
    const value = await response.json();
    if (!validBusinessMetrics(value)) throw new Error('business_metrics');
    if (generation !== ownerAuthGeneration || loadGeneration !== businessMetricsLoadGeneration ||
        !accessToken) return;
    latestBusinessMetrics = value;
    renderBusinessMetrics();
  } catch (error) {
    if (generation === ownerAuthGeneration && loadGeneration === businessMetricsLoadGeneration &&
        !isSignedOutError(error))
      businessMetricsStatus.textContent = 'Activity is unavailable. Refresh to try again.';
  } finally {
    if (generation === ownerAuthGeneration && loadGeneration === businessMetricsLoadGeneration)
      businessMetricsRefresh.disabled = false;
  }
}

function validOwnerUser(value) {
  return value && typeof value === 'object' &&
    typeof value.telegramId === 'string' && /^[1-9][0-9]{0,19}$/u.test(value.telegramId) &&
    ['active', 'inactive', 'blocked', 'archived'].includes(value.status) &&
    typeof value.joinedAt === 'string' && Number.isFinite(Date.parse(value.joinedAt)) &&
    (value.lastActiveAt === null ||
      (typeof value.lastActiveAt === 'string' && Number.isFinite(Date.parse(value.lastActiveAt)))) &&
    validReportCount(value.playerCount) && Array.isArray(value.playerIds) &&
    value.playerIds.length <= 5 && value.playerIds.length <= value.playerCount &&
    value.playerIds.every((id) => typeof id === 'string' &&
      /^[^\s\u0000-\u001f\u007f]{1,64}$/u.test(id)) &&
    validReportCount(value.automaticCredits) && validReportMinor(value.automaticAmountMinor);
}

function renderOwnerUser(value) {
  const card = document.createElement('article');
  card.className = 'request-card';
  const title = document.createElement('h3');
  title.textContent = 'Telegram ID ' + value.telegramId;
  const facts = document.createElement('dl');
  facts.className = 'transaction-facts';
  transactionFact(facts, 'Account status', value.status);
  transactionFact(facts, 'Joined', transactionDate(value.joinedAt));
  transactionFact(facts, 'Last bot activity', value.lastActiveAt ?
    transactionDate(value.lastActiveAt) : 'No activity recorded');
  transactionFact(facts, 'Saved Player ID', value.playerIds.length ?
    value.playerIds.join(', ') + (value.playerCount > value.playerIds.length
      ? ' · ' + (value.playerCount - value.playerIds.length) + ' more' : '') : 'None saved');
  transactionFact(facts, 'Confirmed automatic credits',
    value.automaticCredits.toLocaleString('en-US') + ' · ' +
    reportEtb(value.automaticAmountMinor));
  card.append(title, facts);
  return card;
}

async function loadOwnerUsers(reset) {
  if (!accessToken) return;
  const input = ownerUsersSearch.value.trim();
  if (reset && input && !/^[1-9][0-9]{0,19}$/u.test(input)) {
    ownerUsersStatus.textContent = 'Enter an exact numeric Telegram ID, or clear the field.';
    return;
  }
  const search = reset ? (input || null) : ownerUsersAppliedSearch;
  const offset = reset ? 0 : ownerUsersOffset;
  const generation = ownerAuthGeneration;
  const loadGeneration = ++ownerUsersLoadGeneration;
  ownerUsersRefresh.disabled = true;
  ownerUsersMore.disabled = true;
  ownerUsersStatus.textContent = 'Loading users…';
  try {
    const query = 'limit=25&offset=' + offset +
      (search ? '&telegramId=' + encodeURIComponent(search) : '');
    const response = await ownerRequest('/v1/owner/users?' + query,
      { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('owner_users');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.users) || payload.users.length > 25 ||
        typeof payload.hasMore !== 'boolean' ||
        !payload.users.every(validOwnerUser) || (payload.hasMore && payload.users.length !== 25))
      throw new Error('owner_users');
    if (generation !== ownerAuthGeneration || loadGeneration !== ownerUsersLoadGeneration ||
        !accessToken) return;
    if (reset) {
      ownerUsersList.replaceChildren();
      ownerUsersAppliedSearch = search;
    }
    for (const value of payload.users) ownerUsersList.append(renderOwnerUser(value));
    ownerUsersOffset = offset + payload.users.length;
    ownerUsersMore.hidden = !payload.hasMore || ownerUsersOffset > 10000;
    ownerUsersStatus.textContent = ownerUsersOffset === 0
      ? (search ? 'No user found for this Telegram ID.' : 'No bot users yet.')
      : 'Showing ' + ownerUsersOffset + (search ? ' matching user.' :
          ' bot users, newest first.');
  } catch (error) {
    if (generation === ownerAuthGeneration && loadGeneration === ownerUsersLoadGeneration &&
        !isSignedOutError(error))
      ownerUsersStatus.textContent = 'Users are unavailable. Refresh to try again.';
  } finally {
    if (generation === ownerAuthGeneration && loadGeneration === ownerUsersLoadGeneration) {
      ownerUsersRefresh.disabled = false;
      ownerUsersMore.disabled = false;
    }
  }
}

function validOwnerReferralDashboard(value) {
  return value && typeof value === 'object' &&
    typeof value.enabled === 'boolean' &&
    validReportMinor(value.rewardMinor) &&
    value.minimumFirstDepositMinor === '2500' &&
    value.minimumPayoutMinor === '2500' &&
    typeof value.version === 'string' && /^[1-9][0-9]*$/u.test(value.version) &&
    validReportCount(value.invitedCount) && validReportCount(value.qualifiedCount) &&
    validReportCount(value.pendingCount) && validReportMinor(value.pendingMinor) &&
    Array.isArray(value.requests) && value.requests.length <= 50 &&
    value.requests.length <= value.pendingCount &&
    value.requests.every((row) => row && typeof row === 'object' &&
      typeof row.id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(row.id) &&
      typeof row.telegramId === 'string' && /^[1-9][0-9]{0,19}$/u.test(row.telegramId) &&
      validReportMinor(row.amountMinor) &&
      typeof row.playerId === 'string' && /^[^\s\u0000-\u001f\u007f]{1,64}$/u.test(row.playerId) &&
      typeof row.requestedAt === 'string' && Number.isFinite(Date.parse(row.requestedAt)));
}

function renderOwnerReferralRequest(value) {
  const card = document.createElement('article');
  card.className = 'request-card';
  const title = document.createElement('h3');
  title.textContent = reportEtb(value.amountMinor) + ' · Telegram ID ' + value.telegramId;
  const facts = document.createElement('dl');
  facts.className = 'transaction-facts';
  transactionFact(facts, 'Credit to Player ID', value.playerId);
  transactionFact(facts, 'Requested', transactionDate(value.requestedAt));
  transactionFact(facts, 'Status', value.status === 'pending' ? 'Pending' :
    value.status === 'paid' ? 'Credited' : 'Declined');
  if (value.decidedAt) transactionFact(facts, 'Decided', transactionDate(value.decidedAt));
  card.append(title, facts);
  if (value.status !== 'pending') return card;
  const actions = document.createElement('div');
  actions.className = 'owner-referral-actions';
  const paid = document.createElement('button');
  paid.type = 'button';
  paid.textContent = 'Mark credited';
  paid.addEventListener('click', () => void decideOwnerReferral(value, 'paid'));
  const reject = document.createElement('button');
  reject.type = 'button';
  reject.className = 'secondary';
  reject.textContent = 'Reject request';
  reject.addEventListener('click', () => void decideOwnerReferral(value, 'rejected'));
  actions.append(paid, reject);
  card.append(actions);
  return card;
}

function validOwnerReferralHistory(value, status) {
  if (!value || typeof value !== 'object' || value.status !== status ||
      !validReportCount(value.totalCount) || !validReportMinor(value.totalMinor) ||
      typeof value.hasMore !== 'boolean' || !Array.isArray(value.requests) ||
      value.requests.length > 25 || value.requests.length > value.totalCount ||
      (value.hasMore ?
        value.requests.length !== 25 || typeof value.nextBeforeAt !== 'string' ||
        !Number.isFinite(Date.parse(value.nextBeforeAt)) ||
        typeof value.nextBeforeId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value.nextBeforeId) :
        value.nextBeforeAt !== null || value.nextBeforeId !== null)) return false;
  return value.requests.every((row) => row && typeof row === 'object' &&
    row.status === status &&
    typeof row.id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(row.id) &&
    typeof row.telegramId === 'string' && /^[1-9][0-9]{0,19}$/u.test(row.telegramId) &&
    validReportMinor(row.amountMinor) &&
    typeof row.playerId === 'string' && /^[^\s\u0000-\u001f\u007f]{1,64}$/u.test(row.playerId) &&
    typeof row.requestedAt === 'string' && Number.isFinite(Date.parse(row.requestedAt)) &&
    (status === 'pending' ? row.decidedAt === null :
      typeof row.decidedAt === 'string' && Number.isFinite(Date.parse(row.decidedAt))));
}

async function loadOwnerReferralHistory(reset) {
  if (!accessToken) return false;
  if (reset) {
    ownerReferralHistoryCursor = null;
    ownerReferralsList.replaceChildren();
    ownerReferralsMore.hidden = true;
  } else if (!ownerReferralHistoryCursor) return false;
  const generation = ownerAuthGeneration;
  const loadGeneration = ++ownerReferralHistoryLoadGeneration;
  const status = ownerReferralsFilter.value;
  const cursor = ownerReferralHistoryCursor;
  ownerReferralsMore.disabled = true;
  ownerReferralsStatus.textContent = 'Loading credit requests…';
  try {
    const params = new URLSearchParams({ status });
    if (cursor) {
      params.set('beforeAt', cursor.beforeAt);
      params.set('beforeId', cursor.beforeId);
    }
    const response = await ownerRequest('/v1/owner/referrals/history?' + params.toString(),
      { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('owner_referral_history');
    const value = await response.json();
    if (!validOwnerReferralHistory(value, status)) throw new Error('owner_referral_history');
    if (generation !== ownerAuthGeneration ||
        loadGeneration !== ownerReferralHistoryLoadGeneration || !accessToken) return false;
    if (reset) ownerReferralsList.replaceChildren(...value.requests.map(renderOwnerReferralRequest));
    else ownerReferralsList.append(...value.requests.map(renderOwnerReferralRequest));
    ownerReferralHistoryCursor = value.hasMore
      ? { beforeAt: value.nextBeforeAt, beforeId: value.nextBeforeId } : null;
    ownerReferralsMore.hidden = !value.hasMore;
    const label = status === 'pending' ? 'pending' :
      status === 'paid' ? 'credited' : 'declined';
    ownerReferralsStatus.textContent = value.totalCount === 0
      ? 'No ' + label + ' credit requests.'
      : 'Showing ' + ownerReferralsList.children.length + ' of ' +
        value.totalCount + ' ' + label + ' requests · ' + reportEtb(value.totalMinor);
    return true;
  } catch (error) {
    if (generation === ownerAuthGeneration &&
        loadGeneration === ownerReferralHistoryLoadGeneration && !isSignedOutError(error))
      ownerReferralsStatus.textContent = 'Credit request history is unavailable. Refresh to try again.';
    return false;
  } finally {
    if (generation === ownerAuthGeneration && loadGeneration === ownerReferralHistoryLoadGeneration)
      ownerReferralsMore.disabled = false;
  }
}

async function loadOwnerReferrals() {
  if (!accessToken) return false;
  const generation = ownerAuthGeneration;
  const loadGeneration = ++ownerReferralsLoadGeneration;
  ownerReferralsRefresh.disabled = true;
  ownerReferralsToggle.disabled = true;
  ownerReferralsStatus.textContent = 'Loading referral rewards…';
  try {
    const response = await ownerRequest('/v1/owner/referrals', { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('owner_referrals');
    const value = await response.json();
    if (!validOwnerReferralDashboard(value)) throw new Error('owner_referrals');
    if (generation !== ownerAuthGeneration || loadGeneration !== ownerReferralsLoadGeneration ||
        !accessToken) return false;
    ownerReferralsFacts.replaceChildren();
    transactionFact(ownerReferralsFacts, 'Invited users', value.invitedCount.toLocaleString('en-US'));
    transactionFact(ownerReferralsFacts, 'Qualified invites', value.qualifiedCount.toLocaleString('en-US'));
    transactionFact(ownerReferralsFacts, 'Awaiting credit',
      value.pendingCount.toLocaleString('en-US') + ' · ' + reportEtb(value.pendingMinor));
    ownerReferralsEnabled = value.enabled;
    ownerReferralsToggle.disabled = false;
    ownerReferralsToggle.textContent = value.enabled ? 'Turn off referrals' : 'Turn on referrals';
    ownerReferralsToggle.className = value.enabled ? 'secondary' : '';
    ownerReferralsEnabledStatus.textContent = value.enabled
      ? 'Referrals are on. New invites and qualifying first deposits can earn rewards.'
      : 'Referrals are off. New invites, rewards, and credit requests are paused. Existing balances and pending requests remain.';
    ownerReferralsReward.value = String(BigInt(value.rewardMinor) / 100n) + '.' +
      String(BigInt(value.rewardMinor) % 100n).padStart(2, '0');
    return await loadOwnerReferralHistory(true);
  } catch (error) {
    if (generation === ownerAuthGeneration && loadGeneration === ownerReferralsLoadGeneration &&
        !isSignedOutError(error)) {
      ownerReferralsStatus.textContent = 'Referral rewards are unavailable. Refresh to try again.';
      ownerReferralsEnabledStatus.textContent = 'Referral status is unavailable. Refresh before changing it.';
    }
    return false;
  } finally {
    if (generation === ownerAuthGeneration && loadGeneration === ownerReferralsLoadGeneration)
      ownerReferralsRefresh.disabled = false;
  }
}

function ownerReferralHeaders(requestId) {
  return {
    'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'owner-referrals-v1',
    'x-idempotency-key': requestId,
  };
}

async function saveOwnerReferralReward() {
  if (!accessToken || ownerReferralsBusy) return;
  const rewardMinor = parseEtbMinor(ownerReferralsReward.value.trim());
  if (rewardMinor === null || BigInt(rewardMinor) < 100n || BigInt(rewardMinor) > 100000n) {
    ownerReferralsStatus.textContent = 'Enter a reward from 1.00 to 1,000.00 ETB.';
    return;
  }
  if (!window.confirm('Set the reward for future qualified invites to ' +
      reportEtb(rewardMinor) + '? Existing earned rewards keep their amount.')) return;
  ownerReferralsBusy = true;
  ownerReferralsSave.disabled = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/referrals/reward', {
      method: 'POST', headers: ownerReferralHeaders(requestId),
      body: JSON.stringify({ rewardMinor, requestId }),
    });
    if (!response.ok) throw new Error('owner_referral_setting');
    if (await loadOwnerReferrals())
      ownerReferralsStatus.textContent = 'Reward saved for future qualified invites.';
  } catch (error) {
    if (!isSignedOutError(error))
      ownerReferralsStatus.textContent = 'The update could not be confirmed. Refresh to check the current reward.';
  } finally {
    ownerReferralsBusy = false;
    ownerReferralsSave.disabled = false;
  }
}

async function toggleOwnerReferrals() {
  if (!accessToken || ownerReferralsBusy || ownerReferralsEnabled === null) return;
  const enabled = !ownerReferralsEnabled;
  if (!window.confirm(enabled
    ? 'Turn on referrals for new invites and qualifying first deposits?'
    : 'Turn off referrals? New invites, rewards, and credit requests will stop. Earned balances and pending requests remain.')) return;
  ownerReferralsBusy = true;
  ownerReferralsToggle.disabled = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/referrals/enabled', {
      method: 'POST', headers: ownerReferralHeaders(requestId),
      body: JSON.stringify({ enabled, requestId }),
    });
    if (!response.ok) throw new Error('owner_referral_enabled');
    await loadOwnerReferrals();
  } catch (error) {
    if (!isSignedOutError(error))
      ownerReferralsEnabledStatus.textContent = 'The change could not be confirmed. Refresh to check the current status.';
  } finally {
    ownerReferralsBusy = false;
  }
}

async function decideOwnerReferral(value, decision) {
  if (!accessToken || ownerReferralsBusy) return;
  const prompt = decision === 'paid'
    ? 'Only continue after you have credited ' + reportEtb(value.amountMinor) +
      ' to KemerBet Player ID ' + value.playerId + ' outside FetanAgent. Mark this request paid?'
    : 'Reject this request and return ' + reportEtb(value.amountMinor) +
      ' to the user’s available reward balance?';
  if (!window.confirm(prompt)) return;
  ownerReferralsBusy = true;
  const requestId = crypto.randomUUID();
  try {
    const response = await ownerRequest('/v1/owner/referrals/' +
      encodeURIComponent(value.id) + '/decision', {
      method: 'POST', headers: ownerReferralHeaders(requestId),
      body: JSON.stringify({ decision, decisionConfirmed: true, requestId }),
    });
    if (!response.ok) throw new Error('owner_referral_decision');
    if (await loadOwnerReferrals())
      ownerReferralsStatus.textContent = decision === 'paid'
        ? 'Manual reward credit recorded.' : 'Request rejected. The user may request credit again.';
  } catch (error) {
    if (!isSignedOutError(error))
      ownerReferralsStatus.textContent = 'The decision could not be confirmed. Refresh before acting again.';
  } finally {
    ownerReferralsBusy = false;
  }
}

ownerReferralsRefresh.addEventListener('click', () => void loadOwnerReferrals());
ownerReferralsFilter.addEventListener('change', () => void loadOwnerReferralHistory(true));
ownerReferralsMore.addEventListener('click', () => void loadOwnerReferralHistory(false));
ownerReferralsToggle.addEventListener('click', () => void toggleOwnerReferrals());
ownerReferralsSettingForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void saveOwnerReferralReward();
});

businessMetricsRefresh.addEventListener('click', () => void loadBusinessMetrics());
businessPeriodButtons.forEach((button, index) => button.addEventListener('click', () => {
  selectedBusinessPeriod = ['today', 'week', 'month'][index];
  renderBusinessMetrics();
}));
ownerUsersRefresh.addEventListener('click', () => void loadOwnerUsers(true));
ownerUsersMore.addEventListener('click', () => void loadOwnerUsers(false));
ownerUsersSearchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void loadOwnerUsers(true);
});
ownerUsersClear.addEventListener('click', () => {
  ownerUsersSearch.value = '';
  void loadOwnerUsers(true);
});

async function loadSystemOverview() {
  if (!accessToken) return;
  const generation = ownerAuthGeneration;
  const loadGeneration = ++systemOverviewLoadGeneration;
  window.clearTimeout(systemOverviewPollTimer);
  systemOverviewPollTimer = undefined;
  systemOverviewRefresh.disabled = true;
  systemOverviewStatus.textContent = 'Loading system status…';
  if (!latestSystemOverview)
    systemOverviewAttention.textContent = 'Checking work that needs attention…';
  try {
    const [response, healthResponse, availabilityResponse] = await Promise.all([
      ownerRequest('/v1/owner/system-overview', { method: 'GET', headers: {} }),
      ownerRequest('/v1/owner/device-health', { method: 'GET', headers: {} }).catch(() => null),
      ownerRequest('/v1/owner/deposit-availability', { method: 'GET', headers: {} }).catch(() => null),
    ]);
    if (!response.ok) throw new Error('system_overview');
    const value = await response.json();
    if (!validSystemOverview(value)) throw new Error('system_overview');
    const healthPayload = healthResponse?.ok ? await healthResponse.json().catch(() => null) : null;
    const availabilityPayload = availabilityResponse?.ok ?
      await availabilityResponse.json().catch(() => null) : null;
    if (generation !== ownerAuthGeneration || loadGeneration !== systemOverviewLoadGeneration ||
        !accessToken) return;
    latestSystemOverview = value;
    const health = healthPayload?.health;
    const healthLabel = (status, companion) => {
      if (!status || !['active','signed_out','checking','attention','unknown'].includes(status.state))
        return 'Unknown';
      const label = status.state === 'active' ? (companion ? 'Signed in' : 'Active') :
        status.state === 'signed_out' ? 'Signed out' :
        status.state === 'checking' ? 'Checking' :
        status.state === 'attention' ? 'Needs attention' : 'Unknown';
      return label + (typeof status.reportedAt === 'string'
        ? ' · reported ' + transactionDate(status.reportedAt) : '');
    };
    systemOverviewKemerbetSession.textContent = healthLabel(health?.companion, true);
    systemOverviewTelebirrPhone.textContent = healthLabel(health?.receiverPhone, false);
    systemOverviewCbePhone.textContent = healthLabel(health?.receiverPhone, false);
    systemOverviewQueuedSms.textContent = Number.isSafeInteger(health?.receiverPhone?.queuedSmsCount) &&
      typeof health.receiverPhone.reportedAt === 'string'
      ? String(health.receiverPhone.queuedSmsCount) + ' · reported ' +
        transactionDate(health.receiverPhone.reportedAt)
      : 'Unknown';
    const masterEnabled = validDepositAvailability(availabilityPayload?.availability)
      ? availabilityPayload.availability.enabled : null;
    latestHomeDepositAvailability = masterEnabled === null ? null : { enabled: masterEnabled };
    latestDeviceHealth = health || null;
    const modeLabel = (mode) => mode === 'live' ? 'Live' :
      mode === 'dry_run' ? 'Dry run' : mode === 'disabled' ? 'Off' : 'Unknown';
    systemOverviewFacts.replaceChildren();
    systemOverviewFact('Payment verification',modeLabel(value.paymentVerificationMode));
    systemOverviewFact('Deposit execution',modeLabel(value.depositExecutionMode));
    for (const method of value.paymentMethods) {
      const label = method.providerCode === 'telebirr' ? 'TeleBirr' : 'CBE Birr';
      const paused = value.paymentVerificationMode !== 'live' ||
        value.depositExecutionMode !== 'live' ||
        ['payments_paused','sms_route_paused','verification_paused',
          'credit_worker_paused'].includes(method.readiness);
      systemOverviewFact(label + ' deposits', masterEnabled === false ? 'Paused' :
        masterEnabled === null ? 'Unknown' : method.ownerEnabled
          ? (paused ? 'Paused' : method.readiness === 'ready' ? 'Ready' : 'Needs attention') : 'Off');
    }
    systemOverviewFact('Separate TeleBirr receipt lookup',modeLabel(value.telebirrReceiptLookupMode));
    systemOverviewFact('Open deposit jobs',String(value.openDepositJobs));
    systemOverviewFact('Ready deposit jobs',String(value.readyDepositJobs));
    systemOverviewFact('Player ID checks waiting',String(value.pendingPlayerValidations));
    systemOverviewFact('TeleBirr · last payment SMS',value.telebirrSmsLastReceivedAt ?
      transactionDate(value.telebirrSmsLastReceivedAt) : 'None recorded');
    systemOverviewFact('CBE Birr · last payment SMS',value.cbeSmsLastReceivedAt ?
      transactionDate(value.cbeSmsLastReceivedAt) : 'None recorded');
    systemOverviewFact('Dead deposit jobs',String(value.deadDepositJobs));
    systemOverviewFact('Awaiting manual credit',String(value.awaitingManualCredits));
    renderOwnerAlerts();
    systemOverviewStatus.textContent = 'Checked ' + transactionDate(value.checkedAt) +
      ' · Ethiopia time';
  } catch (error) {
    if (generation === ownerAuthGeneration && loadGeneration === systemOverviewLoadGeneration &&
        !isSignedOutError(error)) {
      latestSystemOverview = undefined;
      latestDeviceHealth = null;
      latestHomeDepositAvailability = null;
      systemOverviewKemerbetSession.textContent = 'Unknown';
      systemOverviewTelebirrPhone.textContent = 'Unknown';
      systemOverviewCbePhone.textContent = 'Unknown';
      systemOverviewQueuedSms.textContent = 'Unknown';
      renderOwnerAlerts();
      systemOverviewStatus.textContent = 'System status is unavailable. Refresh to try again.';
    }
  } finally {
    if (generation === ownerAuthGeneration && loadGeneration === systemOverviewLoadGeneration) {
      systemOverviewRefresh.disabled = false;
      if (accessToken && !document.hidden)
        systemOverviewPollTimer = window.setTimeout(() => void loadSystemOverview(), 30_000);
    }
  }
}

function renderSmsInboxPayment(value) {
  const card = document.createElement('article');
  card.className = 'request-card';
  const title = document.createElement('h3');
  title.textContent = (value.providerCode === 'cbe_birr' ? 'CBE Birr' : 'TeleBirr') +
    ' · ' + (value.reference || value.referenceMasked || 'Reference not stored for older SMS');
  const facts = document.createElement('dl');
  facts.className = 'transaction-facts';
  transactionFact(facts,'Amount',minorEtb(value.amountMinor));
  transactionFact(facts,'Payment time',transactionDate(value.paymentAt));
  transactionFact(facts,'Received by phone',transactionDate(value.receivedAt));
  transactionFact(facts,'Receiving account',value.receiverHolderName +
    ' · ' + (value.receiverAccount || value.receiverAccountMasked));
  transactionFact(facts,'Player ID',value.playerId || value.playerMasked || 'No linked Player');
  const statusLabels = {
    unmatched: 'No customer submission',
    submission_waiting: 'Waiting for payment match',
    pending_review: 'Pending review',
    auto_processing: 'Automatic credit in progress',
    auto_credited: 'Automatically credited',
    auto_not_credited: 'Automatic credit stopped',
    auto_used: 'Reference already used',
    awaiting_manual_credit: 'Awaiting manual credit',
    manually_credited: 'Manually credited',
    rejected: 'Rejected',
  };
  transactionFact(facts,'Status',statusLabels[value.status] || value.status.replaceAll('_',' '));
  card.append(title,facts);
  if (value.canMarkManuallyCredited) card.append(manualCompletionForm({
    caseId: null, paymentEventId: value.paymentEventId, providerCode: value.providerCode,
    candidateId: value.candidateId, playerMasked: value.playerMasked,
  },true));
  return card;
}

async function loadReceiverSmsInbox(reset) {
  if (!accessToken) return;
  const filters = reset ? {
    provider: receiverSmsInboxProviderFilter.value,
    status: receiverSmsInboxStatusFilter.value,
  } : receiverSmsInboxAppliedFilters;
  if (reset) receiverSmsInboxAppliedFilters = filters;
  const generation = ownerAuthGeneration;
  const loadGeneration = ++receiverSmsInboxLoadGeneration;
  const offset = reset ? 0 : receiverSmsInboxOffset;
  receiverSmsInboxRefresh.disabled = true;
  receiverSmsInboxMore.disabled = true;
  receiverSmsInboxStatus.textContent = 'Loading received payments…';
  try {
    const query = 'limit=50&offset=' + offset +
      (filters.provider !== 'all' ? '&provider=' + encodeURIComponent(filters.provider) : '') +
      (filters.status !== 'all' ? '&status=' + encodeURIComponent(filters.status) : '');
    const response = await ownerRequest('/v1/owner/receiver-sms-inbox?' + query,
      { method: 'GET', headers: {} });
    if (!response.ok) throw new Error('sms_inbox');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.payments) || payload.payments.length > 50 ||
        !payload.payments.every(validSmsInboxPayment)) throw new Error('sms_inbox');
    if (generation !== ownerAuthGeneration || loadGeneration !== receiverSmsInboxLoadGeneration ||
        !accessToken) return;
    if (reset) receiverSmsInboxList.replaceChildren();
    for (const value of payload.payments) receiverSmsInboxList.append(renderSmsInboxPayment(value));
    receiverSmsInboxOffset = offset + payload.payments.length;
    receiverSmsInboxMore.hidden = payload.payments.length < 50 || receiverSmsInboxOffset > 10000;
    receiverSmsInboxStatus.textContent = payload.payments.length === 0 && reset
      ? (filters.provider === 'all' && filters.status === 'all'
          ? 'No payment SMS received yet.' : 'No payment SMS match these filters.')
      : 'Showing ' + receiverSmsInboxOffset + ' payment SMS, newest first.';
  } catch (error) {
    if (generation === ownerAuthGeneration && loadGeneration === receiverSmsInboxLoadGeneration &&
        !isSignedOutError(error))
      receiverSmsInboxStatus.textContent = 'Received payments are unavailable. Refresh to try again.';
  } finally {
    if (generation === ownerAuthGeneration && loadGeneration === receiverSmsInboxLoadGeneration) {
      receiverSmsInboxRefresh.disabled = false;
      receiverSmsInboxMore.disabled = false;
    }
  }
}

receiverSmsOldRefresh.addEventListener('click', () => void loadSubmittedPaymentViews(true));
onewinPaymentReviewsRefresh.addEventListener('click', () => void loadOnewinPaymentReviews(true));
onewinPaymentReviewsMore.addEventListener('click', () => void loadOnewinPaymentReviews(false));
setCbeBankManualHistoryOpen(false);
cbeBankManualHistoryToggle.addEventListener('click', () => {
  const open = cbeBankManualHistory.hidden;
  setCbeBankManualHistoryOpen(open);
  if (open) void loadCbeBankManualCredits();
});
cbeBankManualRefresh.addEventListener('click', () => void loadCbeBankManualCredits());
cbeBankManualForm.addEventListener('submit', (event) => void submitCbeBankManualCredit(event));
manualPaymentStatusFilter.addEventListener('change', () => void loadSubmittedPaymentViews(true));
manualPaymentMore.addEventListener('click', () => void loadSubmittedPaymentViews(false));
receiverSmsInboxRefresh.addEventListener('click', () => void loadReceiverSmsInbox(true));
systemOverviewRefresh.addEventListener('click', () => void loadSystemOverview());
systemOverviewOpenSystem.addEventListener('click', () =>
  openOwnerControl('system', 'routine-processing-title'));
receiverSmsInboxMore.addEventListener('click', () => void loadReceiverSmsInbox(false));
receiverSmsInboxFilters.addEventListener('submit', (event) => {
  event.preventDefault();
  void loadReceiverSmsInbox(true);
});
receiverSmsInboxProviderFilter.addEventListener('change', () => void loadReceiverSmsInbox(true));
receiverSmsInboxStatusFilter.addEventListener('change', () => void loadReceiverSmsInbox(true));
receiverSmsInboxClear.addEventListener('click', () => {
  receiverSmsInboxProviderFilter.value = 'all';
  receiverSmsInboxStatusFilter.value = 'all';
  void loadReceiverSmsInbox(true);
});

function scheduleTelebirrFastAlertRefresh() {
  window.setTimeout(() => {
    if (accessToken && document.visibilityState !== 'hidden') {
      void loadTelebirrFastAlerts();
    }
    scheduleTelebirrFastAlertRefresh();
  }, 30000);
}
scheduleTelebirrFastAlertRefresh();

const dryRunFixtureChoices = [
  ['valid-completed', 'Completed fixture'],
  ['wrong-receiver', 'Wrong receiver fixture'],
  ['wrong-amount', 'Wrong amount fixture'],
  ['stale-completed', 'Stale fixture'],
  ['future-completed', 'Future timestamp fixture'],
  ['pending-status', 'Pending fixture'],
  ['failed-status', 'Failed fixture'],
  ['malformed-layout', 'Malformed fixture'],
  ['unknown-status', 'Unknown status fixture'],
  ['duplicate-reference', 'Duplicate reference fixture'],
  ['unavailable-source', 'Unavailable source fixture'],
];

function validDryRunAssessment(value) {
  if (!value || typeof value !== 'object') return undefined;
  const assessmentId = typeof value.assessmentId === 'string' ? value.assessmentId : undefined;
  const depositIntentId = typeof value.depositIntentId === 'string' ? value.depositIntentId : undefined;
  const fixtureId = typeof value.fixtureId === 'string' ? value.fixtureId : undefined;
  const outcome = value.outcome;
  const reasonCode = typeof value.reasonCode === 'string' ? value.reasonCode : undefined;
  const reviewed =
    (value.reviewDecision === undefined && value.reviewedAt === undefined) ||
    ((value.reviewDecision === 'acknowledged' ||
      value.reviewDecision === 'manual_review_required') &&
      typeof value.reviewedAt === 'string' &&
      Number.isFinite(Date.parse(value.reviewedAt)));
  if (!assessmentId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(assessmentId) ||
      !depositIntentId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(depositIntentId) ||
      !fixtureId || !dryRunFixtureChoices.some(([id]) => id === fixtureId) ||
      (outcome !== 'would_verify' && outcome !== 'would_reject' && outcome !== 'would_review') ||
      !reasonCode || typeof value.assessedAt !== 'string' || !Number.isFinite(Date.parse(value.assessedAt)) || !reviewed) return undefined;
  return { assessedAt: value.assessedAt, assessmentId, depositIntentId, fixtureId, outcome,
    reasonCode, reviewDecision: value.reviewDecision, reviewedAt: value.reviewedAt };
}

async function assessDryRunDeposit(deposit, fixtureId) {
  if (!deposit.reference) return;
  setNotice('Running redacted advisory fixture assessment\u2026');
  try {
    const response = await ownerRequest('/v1/owner/dry-run-deposit-intake/' +
      encodeURIComponent(deposit.depositIntentId) + '/fixture-assessments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fixtureId }),
    });
    if (!response.ok) throw new Error('assessment');
    setNotice('Advisory fixture result recorded. No payment was verified or approved.');
    await loadDepositIntake();
  } catch (error) {
    if (!isSignedOutError(error)) setNotice('Advisory fixture assessment failed. The payment ledger was not changed.');
  }
}

async function reviewDryRunAssessment(assessmentId, decision) {
  if (!window.confirm('This records an advisory review only. It does not verify, approve, credit, or execute a payment.')) return;
  setNotice('Recording advisory Owner review\u2026');
  try {
    const response = await ownerRequest('/v1/owner/dry-run-fixture-assessments/' +
      encodeURIComponent(assessmentId) + '/review', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
    if (!response.ok) throw new Error('review');
    setNotice('Advisory review recorded. Financial actions remain disabled.');
    await loadDepositIntake();
  } catch (error) {
    if (!isSignedOutError(error)) setNotice('Advisory review failed. No payment action was started.');
  }
}

function renderDepositIntake(deposits, assessments) {
  clearDepositIntake();
  if (deposits.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No dry-run deposit intents.';
    depositIntakeList.append(empty);
    return;
  }
  for (const deposit of deposits) {
    const card = document.createElement('article');
    card.className = 'request-card';
    const title = document.createElement('h3');
    title.textContent = deposit.playerId + ' \u00b7 ' + (Number(deposit.amountMinor) / 100).toFixed(2) + ' ETB';
    const metadata = document.createElement('p');
    metadata.className = 'request-meta';
    metadata.textContent = 'CBE Birr \u00b7 ' + deposit.receiverAccountMasked + ' \u00b7 opened ' +
      new Date(deposit.openedAt).toLocaleString() + (deposit.reference ? ' \u00b7 reference ' + deposit.reference : ' \u00b7 awaiting reference');
    card.append(title, metadata);
    const latest = assessments.find((assessment) => assessment.depositIntentId === deposit.depositIntentId);
    if (latest) {
      const result = document.createElement('p');
      result.className = 'request-meta';
      result.textContent = 'Advisory only: ' + latest.outcome.replaceAll('_', ' ') + ' \u00b7 ' +
        latest.reasonCode.replaceAll('_', ' ') + (latest.reviewDecision ? ' \u00b7 ' + latest.reviewDecision.replaceAll('_', ' ') : '');
      card.append(result);
      if (!latest.reviewDecision) {
        const reviewActions = document.createElement('div');
        reviewActions.className = 'review-actions';
        const acknowledge = document.createElement('button');
        acknowledge.type = 'button';
        acknowledge.textContent = 'Acknowledge simulation';
        acknowledge.addEventListener('click', () => reviewDryRunAssessment(latest.assessmentId, 'acknowledged'));
        const manual = document.createElement('button');
        manual.type = 'button';
        manual.className = 'secondary';
        manual.textContent = 'Require manual review';
        manual.addEventListener('click', () => reviewDryRunAssessment(latest.assessmentId, 'manual_review_required'));
        reviewActions.append(acknowledge, manual);
        card.append(reviewActions);
      }
    }
    if (deposit.reference) {
      const controls = document.createElement('div');
      controls.className = 'review-actions';
      const fixtureSelect = document.createElement('select');
      for (const [id, label] of dryRunFixtureChoices) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = label;
        fixtureSelect.append(option);
      }
      const assessButton = document.createElement('button');
      assessButton.type = 'button';
      assessButton.textContent = 'Run advisory fixture';
      assessButton.addEventListener('click', () => assessDryRunDeposit(deposit, fixtureSelect.value));
      controls.append(fixtureSelect, assessButton);
      card.append(controls);
    }
    depositIntakeList.append(card);
  }
}

async function associatePlayerRequest(requestId) {
  if (!requireOrdinaryKemerbetMutation()) return;
  if (!window.confirm('Confirm that you independently verified this Telegram customer controls the exact KemerBet account. This records ownership only and does not grant deposit eligibility.')) return;
  setNotice('Recording explicit Player ID ownership association\u2026');
  try {
    const response = await ownerRequest('/v1/owner/player-registration-requests/' + encodeURIComponent(requestId) + '/associate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmation: 'owner_verified_platform_ownership' }),
    });
    if (!response.ok) throw new Error('association');
    setNotice('Player ID ownership association recorded. Deposit eligibility remains separate and unavailable.');
    await loadOwnerPlayerQueues();
  } catch (error) {
    if (!isSignedOutError(error)) setNotice('Player ID association failed. Refresh and verify before trying again.');
  }
}

function renderAssociationCandidates(candidates) {
  clearAssociationCandidates();
  if (candidates.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No reviewed Player IDs awaiting ownership confirmation.';
    playerAssociationList.append(empty);
    return;
  }
  for (const candidate of candidates) {
    const card = document.createElement('article');
    card.className = 'request-card';
    const title = document.createElement('h3');
    title.textContent = candidate.playerId;
    const metadata = document.createElement('p');
    metadata.className = 'request-meta';
    metadata.textContent = 'found on KemerBet \u00b7 reviewed ' + new Date(candidate.reviewedAt).toLocaleString();
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.kemerbetStateMutation = 'ordinary';
    button.textContent = 'Confirm ownership only';
    button.disabled = !ordinaryKemerbetMutationAllowed();
    button.addEventListener('click', () => associatePlayerRequest(candidate.requestId));
    card.append(title, metadata, button);
    playerAssociationList.append(card);
  }
}

async function decidePlayerEligibility(player, decision) {
  if (!requireOrdinaryKemerbetMutation()) return;
  const approving = decision === 'eligible';
  const warning = approving
    ? 'Approve this exact Player ID for future deposit intake? Confirm that ownership, validation, and financial review are complete. This does not open a deposit or move money.'
    : 'Revoke this exact Player ID from future deposit intake? Existing immutable records remain retained.';
  if (!window.confirm(warning)) return;
  setNotice(approving ? 'Recording deposit-eligibility approval\u2026' : 'Recording deposit-eligibility revocation\u2026');
  try {
    const response = await ownerRequest('/v1/owner/player-deposit-eligibility/' +
      encodeURIComponent(player.playerAccountId) + '/decide', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        confirmation: approving
          ? 'owner_confirmed_financial_eligibility'
          : 'owner_confirmed_financial_revocation',
        decision,
      }),
    });
    if (!response.ok) throw new Error('eligibility_decision');
    setNotice(approving
      ? 'Deposit eligibility approved. No deposit or financial action was started.'
      : 'Deposit eligibility revoked for future deposits.');
    await loadPlayerEligibility();
  } catch (error) {
    if (!isSignedOutError(error)) setNotice('Deposit-eligibility decision failed. No financial action was started.');
  }
}

function renderPlayerEligibility(players) {
  clearPlayerEligibility();
  renderKemerbetReadinessCohortAvailability(players);
  renderPilotCandidates(players);
  if (players.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No Owner-associated Player IDs.';
    playerEligibilityList.append(empty);
    return;
  }
  const eligibleCount = players.filter((player) => player.decision === 'eligible').length;
  if (eligibleCount > 0) {
    playerEligibilityCurrent.hidden = false;
    playerEligibilityCurrentSummary.textContent = 'Already eligible (' + eligibleCount + ')';
  }
  if (eligibleCount === players.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No Player IDs need an eligibility decision.';
    playerEligibilityList.append(empty);
  }
  for (const player of players) {
    const card = document.createElement('article');
    card.className = 'request-card';
    const title = document.createElement('h3');
    title.textContent = player.playerId;
    const metadata = document.createElement('p');
    metadata.className = 'request-meta';
    metadata.textContent = player.playerStatus + ' \u00b7 validation ' + player.validationStatus +
      ' \u00b7 eligibility ' + (player.decision || 'not decided') +
      (player.decisionVersion ? ' v' + player.decisionVersion : '') +
      (player.decidedAt ? ' \u00b7 ' + new Date(player.decidedAt).toLocaleString() : '');
    const actions = document.createElement('div');
    actions.className = 'review-actions';
    if (player.decision !== 'eligible' && player.playerStatus === 'active' &&
        player.validationStatus === 'valid') {
      const approve = document.createElement('button');
      approve.type = 'button';
      approve.dataset.kemerbetStateMutation = 'ordinary';
      approve.textContent = 'Approve deposit eligibility';
      approve.disabled = !ordinaryKemerbetMutationAllowed();
      approve.addEventListener('click', () => decidePlayerEligibility(player, 'eligible'));
      actions.append(approve);
    }
    if (player.decision !== 'revoked') {
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.dataset.kemerbetStateMutation = 'ordinary';
      revoke.className = 'danger';
      revoke.textContent = 'Revoke deposit eligibility';
      revoke.disabled = !ordinaryKemerbetMutationAllowed();
      revoke.addEventListener('click', () => decidePlayerEligibility(player, 'revoked'));
      actions.append(revoke);
    }
    if (actions.children.length === 1) actions.className = 'review-actions single-action';
    card.append(title, metadata);
    if (actions.children.length > 0) card.append(actions);
    (player.decision === 'eligible' ? playerEligibilityCurrentList : playerEligibilityList).append(card);
  }
}

function reviewButton(label, requestId, decision, className) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.kemerbetStateMutation = 'ordinary';
  button.textContent = label;
  button.disabled = !ordinaryKemerbetMutationAllowed();
  if (className) button.className = className;
  button.addEventListener('click', () => recordPlayerReview(requestId, decision));
  return button;
}

function renderPlayerRequests(requests) {
  clearPlayerRequests();
  if (requests.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No pending KemerBet Player ID requests.';
    playerRequestList.append(empty);
    return;
  }
  for (const request of requests) {
    const card = document.createElement('article');
    card.className = 'request-card';
    const title = document.createElement('h3');
    title.textContent = request.playerId;
    const metadata = document.createElement('p');
    metadata.className = 'request-meta';
    metadata.textContent = request.status.replaceAll('_', ' ') + ' \u00b7 submitted ' + new Date(request.createdAt).toLocaleString();
    const actions = document.createElement('div');
    actions.className = 'review-actions';
    actions.append(
      reviewButton('Found on KemerBet', request.requestId, 'exists'),
      reviewButton('Not found', request.requestId, 'not_found'),
      reviewButton('Needs more evidence', request.requestId, 'review_required', 'secondary'),
      reviewButton('Cancel request', request.requestId, 'cancelled', 'danger'),
    );
    card.append(title, metadata, actions);
    playerRequestList.append(card);
  }
}

async function loadPlayerRequests() {
  refreshRequestsButton.disabled = true;
  try {
    const response = await ownerRequest('/v1/owner/player-registration-requests?limit=25', {
      method: 'GET',
      headers: {},
    });
    if (!response.ok) throw new Error('queue');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.requests) || payload.requests.length > 25) throw new Error('queue');
    const requests = payload.requests.map(validPlayerRequest);
    if (requests.some((request) => !request)) throw new Error('queue');
    renderPlayerRequests(requests);
  } catch (error) {
    clearPlayerRequests();
    if (!isSignedOutError(error)) setNotice('Player ID review queue is unavailable.');
  } finally {
    refreshRequestsButton.disabled = false;
  }
}

async function loadAssociationCandidates() {
  try {
    const response = await ownerRequest('/v1/owner/player-registration-association-candidates?limit=25', {
      method: 'GET',
      headers: {},
    });
    if (!response.ok) throw new Error('association_queue');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.candidates) || payload.candidates.length > 25) throw new Error('association_queue');
    const candidates = payload.candidates.map(validAssociationCandidate);
    if (candidates.some((candidate) => !candidate)) throw new Error('association_queue');
    renderAssociationCandidates(candidates);
  } catch (error) {
    clearAssociationCandidates();
    if (!isSignedOutError(error)) setNotice('Player ID association queue is unavailable.');
  }
}

async function loadPlayerEligibility() {
  try {
    const response = await ownerRequest('/v1/owner/player-deposit-eligibility?limit=50', {
      method: 'GET',
      headers: {},
    });
    if (!response.ok) throw new Error('eligibility_queue');
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.players) || payload.players.length > 50) throw new Error('eligibility_queue');
    const players = payload.players.map(validPlayerEligibility);
    if (players.some((player) => !player)) throw new Error('eligibility_queue');
    renderPlayerEligibility(players);
  } catch (error) {
    clearPlayerEligibility();
    eligibleReadinessCohortPlayerCount = 0;
    updateKemerbetReadinessCohortAvailability();
    if (!isSignedOutError(error)) setNotice('Player-ID deposit eligibility is unavailable.');
  }
}

async function loadDepositIntake() {
  const [response, assessmentResponse] = await Promise.all([
    ownerRequest('/v1/owner/dry-run-deposit-intake?limit=25', { method: 'GET', headers: {} }),
    ownerRequest('/v1/owner/dry-run-fixture-assessments?limit=50', { method: 'GET', headers: {} }),
  ]);
  if (!response.ok || !assessmentResponse.ok) throw new Error('deposit_queue');
  const [payload, assessmentPayload] = await Promise.all([response.json(), assessmentResponse.json()]);
  if (!payload || !Array.isArray(payload.deposits) || payload.deposits.length > 25) throw new Error('deposit_queue');
  if (!assessmentPayload || !Array.isArray(assessmentPayload.assessments) || assessmentPayload.assessments.length > 50) throw new Error('deposit_queue');
  const deposits = payload.deposits.map(validDepositIntake);
  const assessments = assessmentPayload.assessments.map(validDryRunAssessment);
  if (deposits.some((deposit) => !deposit)) throw new Error('deposit_queue');
  if (assessments.some((assessment) => !assessment)) throw new Error('deposit_queue');
  renderDepositIntake(deposits, assessments);
}

function kemerbetReadinessCohortMutationHeaders(requestId) {
  return {
    'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'owner-kemerbet-readiness-cohort-v1',
    'x-idempotency-key': requestId,
  };
}

function confirmKemerbetReadinessCohortPrepared() {
  readinessCohortPrepared = true;
  kemerbetReadinessCohortConfirmation.checked = false;
  clearPendingKemerbetReadinessRequestId();
  setNotice(
    'One-use readiness cohort prepared for five Players. Identifiers are redacted, ' +
      'Transfer is disabled, and no money moved.',
  );
}

async function reconcilePendingKemerbetReadinessCohort() {
  if (!activeKemerbetAgentProfileId || !accessToken ||
      activeKemerbetAgentProfileMutationId !== undefined ||
      activeKemerbetAgentProfileLoadId !== undefined ||
      activeKemerbetSessionMutationId !== undefined ||
      kemerbetAgentProfileLoadState !== 'loaded' || !kemerbetRecoveryLaneKnown) return 'stale';
  const lifecycleObservation = beginKemerbetLifecycleObservation();
  try {
    const response = await ownerRequest('/v1/owner/kemerbet-session', {
      method: 'GET',
      headers: {},
    }, OWNER_RECONCILIATION_REQUEST_TIMEOUT_MS);
    if (!response.ok) {
      await response.json().catch(() => undefined);
      if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return 'stale';
      return 'uncertain';
    }
    const payload = await response.json();
    if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return 'stale';
    const session = validKemerbetSession(payload && payload.session);
    if (!session) return 'uncertain';
    const securityRecoverySessionAllowed = payload.securityRecoverySessionAllowed === true;
    if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return 'stale';
    const rendered = await renderKemerbetSession(
      session,
      securityRecoverySessionAllowed,
      lifecycleObservation,
    );
    if (!rendered || !currentKemerbetLifecycleObservation(lifecycleObservation)) return 'stale';
    if (securityRecoverySessionAllowed ||
        session.quarantine?.reasonCode === 'security_recovery_in_progress') {
      confirmKemerbetReadinessCohortPrepared();
      return 'prepared';
    }
    return 'retry_same_request';
  } catch (error) {
    if (!currentKemerbetLifecycleObservation(lifecycleObservation)) return 'stale';
    if (isSignedOutError(error)) throw error;
    return 'uncertain';
  }
}

async function prepareKemerbetReadinessCohort() {
  if (!requireKemerbetReadinessCohortMutation()) return;
  const hasOpenPilot = currentPilot?.pilotStatus === 'draft' ||
    currentPilot?.pilotStatus === 'armed';
  if (readinessCohortPrepared || !currentPilotLoaded || hasOpenPilot ||
      eligibleReadinessCohortPlayerCount !== 5 ||
      !kemerbetReadinessCohortConfirmation.checked) return;
  if (!window.confirm(
    'Prepare the server-only one-use input from the current exact five eligible KemerBet Players? No identifier or amount is sent by this browser, Transfer remains disabled, and no money moves.',
  )) return;
  setBusy(kemerbetReadinessCohortForm, true);
  try {
    let requestId = readPendingKemerbetReadinessRequestId();
    if (requestId) {
      setNotice(
        'Reconciling the previous readiness request before any retry. Transfer remains disabled ' +
          'and no money moves…',
      );
      const reconciliation = await reconcilePendingKemerbetReadinessCohort();
      if (reconciliation === 'prepared') return;
      if (reconciliation === 'stale') return;
      if (reconciliation === 'uncertain') {
        setNotice(
          'The previous readiness request is still uncertain. Its same one-use request is ' +
            'retained; no retry was sent, Transfer remains disabled, and no money moved.',
        );
        return;
      }
    } else {
      requestId = crypto.randomUUID();
      persistPendingKemerbetReadinessRequestId(requestId);
    }
    setNotice('Preparing the one-use KemerBet readiness cohort with identifiers redacted…');
    const response = await ownerRequest('/v1/owner/kemerbet-readiness-cohort/prepare', {
      method: 'POST',
      headers: kemerbetReadinessCohortMutationHeaders(requestId),
      body: JSON.stringify({
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        requestId,
      }),
    });
    if (response.status !== 200 && response.status !== 201) {
      const failure = await response.json().catch(() => undefined);
      if (response.status === 409 && failure?.error === 'readiness_cohort_open_pilot') {
        await loadCurrentPilot();
        clearPendingKemerbetReadinessRequestId();
        setNotice(
          'Stop the current TeleBirr pilot below before preparing the one-use KemerBet readiness cohort. Money remains disabled.',
        );
        return;
      }
      if (response.status === 400 ||
          (response.status === 409 && failure?.error === 'readiness_cohort_not_ready')) {
        clearPendingKemerbetReadinessRequestId();
      }
      throw new Error('readiness_cohort_prepare');
    }
    const prepared = validKemerbetReadinessCohortReceipt(await response.json());
    if (!prepared || (response.status === 200) !== prepared.alreadyPrepared) {
      throw new Error('readiness_cohort_prepare');
    }
    confirmKemerbetReadinessCohortPrepared();
  } catch (error) {
    if (!isSignedOutError(error)) {
      if (readPendingKemerbetReadinessRequestId()) {
        const reconciliation = await reconcilePendingKemerbetReadinessCohort();
        if (reconciliation === 'prepared') return;
        if (reconciliation === 'stale') return;
        setNotice(
          reconciliation === 'uncertain'
            ? 'Readiness preparation is temporarily unreachable. The same one-use request is ' +
                'retained for reconciliation; no retry was sent and no money moved.'
            : 'No completed readiness cohort was found. The same one-use request is retained ' +
                'for the next confirmed retry; Transfer remains disabled and no money moved.',
        );
      } else {
        setNotice(
          'Readiness-cohort preparation was rejected. Nothing was transferred and no money moved.',
        );
      }
    }
  } finally {
    setBusy(kemerbetReadinessCohortForm, false);
    updateKemerbetReadinessCohortAvailability();
    applyKemerbetQuarantineMutationBoundary();
  }
}

function companionDevicePairingMutationHeaders(requestId) {
  return {
    'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'owner-companion-device-pairing-v1',
    'x-idempotency-key': requestId,
  };
}

async function issueCompanionDevicePairing() {
  if (ownerAuthConfig?.companionDevicePairingConfigured !== true ||
      currentCompanionDevicePairing || !companionDevicePairingConfirmation.checked) return;
  if (!window.confirm(
    'Create one twelve-hour public-key pairing package for this Windows companion? ' +
    'Player lookup, Amount, Notes, Transfer, settlement, execution, and money movement remain disabled.',
  )) return;
  const requestId = readPendingCompanionDevicePairingRequestId() ?? crypto.randomUUID();
  persistPendingCompanionDevicePairingRequestId(requestId);
  setBusy(companionDevicePairingForm, true);
  setNotice('Creating or reconciling the one-use Windows companion pairing package…');
  let terminalFailure = false;
  let specificFailureNotice = false;
  try {
    const response = await ownerRequest('/v1/owner/companion-device-pairing', {
      method: 'POST',
      headers: companionDevicePairingMutationHeaders(requestId),
      body: JSON.stringify({
        confirmation: 'owner_confirmed_windows_companion_pairing_only_no_money',
        requestId,
      }),
    });
    if (response.status !== 200 && response.status !== 201) {
      const failure = await response.json().catch(() => undefined);
      if (response.status === 400 || response.status === 409) {
        terminalFailure = true;
        clearPendingCompanionDevicePairingRequestId();
      }
      if (response.status === 409 &&
          failure?.error === 'companion_device_pairing_not_configured') {
        specificFailureNotice = true;
        setNotice('Windows companion pairing is not provisioned on the server yet.');
      } else if (response.status === 409 &&
          failure?.error === 'companion_device_pairing_not_ready') {
        specificFailureNotice = true;
        setNotice(
          'Windows companion pairing is not ready. Keep money disabled and verify the independent bridge signer and Supabase state.',
        );
      }
      throw new Error('companion_device_pairing_issue');
    }
    const receipt = validCompanionDevicePairingReceipt(await response.json());
    if (!receipt || (response.status === 200) !== receipt.alreadyIssued) {
      throw new Error('companion_device_pairing_receipt');
    }
    if (Date.parse(receipt.expiresAt) <= Date.now()) {
      terminalFailure = true;
      clearPendingCompanionDevicePairingRequestId();
      throw new Error('companion_device_pairing_expired');
    }
    showCompanionDevicePairing(receipt);
    setNotice(
      receipt.alreadyIssued
        ? 'The exact Windows pairing package was recovered. Paste it only into the local companion before it expires.'
        : 'Windows pairing package created. Paste it only into the local companion before it expires.',
    );
  } catch (error) {
    if (!isSignedOutError(error) && !terminalFailure) {
      setNotice(
        'Windows pairing acknowledgement is uncertain. The same request ID is retained; the next confirmed attempt can recover only that exact package.',
      );
    } else if (!isSignedOutError(error) && !specificFailureNotice) {
      setNotice('No Windows companion pairing package was created. Review readiness before retrying.');
    }
  } finally {
    setBusy(companionDevicePairingForm, false);
    updateCompanionDevicePairingAvailability();
  }
}

function telebirrDevicePairingMutationHeaders(requestId) {
  return {
    'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'owner-telebirr-device-pairing-v1',
    'x-idempotency-key': requestId,
  };
}

async function issueTelebirrDevicePairing() {
  if (!telebirrDevicePairingPilotReady() ||
      ownerAuthConfig?.telebirrDevicePairingConfigured !== true ||
      currentTelebirrDevicePairing ||
      !telebirrDevicePairingConfirmation.checked) return;
  if (!window.confirm(
    'Create one twelve-hour pairing-only package for the dedicated Android phone? ' +
    'Assignment polling, verification, execution, and money movement remain disabled.',
  )) return;

  const requestId = readPendingTelebirrDevicePairingRequestId() ?? crypto.randomUUID();
  persistPendingTelebirrDevicePairingRequestId(requestId);
  setBusy(telebirrDevicePairingForm, true);
  setNotice('Creating or reconciling the one-use Android pairing package…');
  let terminalFailure = false;
  let specificFailureNotice = false;
  try {
    const response = await ownerRequest('/v1/owner/telebirr-device-pairing', {
      method: 'POST',
      headers: telebirrDevicePairingMutationHeaders(requestId),
      body: JSON.stringify({
        confirmation: 'owner_confirmed_pairing_only_no_money',
        requestId,
      }),
    });
    if (response.status !== 200 && response.status !== 201) {
      const failure = await response.json().catch(() => undefined);
      if (response.status === 400 || response.status === 409) {
        terminalFailure = true;
        clearPendingTelebirrDevicePairingRequestId();
      }
      if (response.status === 409 && failure?.error === 'device_pairing_not_configured') {
        specificFailureNotice = true;
        setNotice(
          'Android pairing is not provisioned on the Owner server yet. No package was created.',
        );
      } else if (response.status === 409 && failure?.error === 'device_pairing_not_ready') {
        specificFailureNotice = true;
        setNotice(
          'Android pairing is not ready. Keep money disabled and verify the armed pilot, receiver profile, and signing-key state.',
        );
      }
      throw new Error('device_pairing_issue');
    }
    const receipt = validTelebirrDevicePairingReceipt(await response.json());
    if (!receipt || (response.status === 200) !== receipt.alreadyIssued) {
      throw new Error('device_pairing_receipt');
    }
    if (Date.parse(receipt.expiresAt) <= Date.now()) {
      terminalFailure = true;
      clearPendingTelebirrDevicePairingRequestId();
      throw new Error('device_pairing_expired');
    }
    showTelebirrDevicePairing(receipt);
    setNotice(
      receipt.alreadyIssued
        ? 'The exact one-use package was recovered. Copy it directly to the Android phone before it expires.'
        : 'One-use package created. Copy it directly to the Android phone before it expires.',
    );
  } catch (error) {
    if (!isSignedOutError(error) && !terminalFailure) {
      setNotice(
        'Pairing acknowledgement is uncertain. The same request ID is retained; the next confirmed attempt can recover only that exact package.',
      );
    } else if (!isSignedOutError(error) && !specificFailureNotice) {
      setNotice('No Android pairing package was created. Review readiness before trying again.');
    }
  } finally {
    setBusy(telebirrDevicePairingForm, false);
    updateTelebirrDevicePairingAvailability();
  }
}

function pilotMutationHeaders(requestId) {
  return {
    'content-type': 'application/json',
    'x-fetanagent-owner-csrf': 'private-live-pilot-v1',
    'x-idempotency-key': requestId,
  };
}

async function prepareFixedPilot() {
  if (!requirePilotDryRunMutation() || currentPilot ||
      selectedPilotPlayerIds.size !== 5 || !pilotConfirmation.checked) return;
  if (!window.confirm(
    'Prepare exactly five selected Players for the fixed TeleBirr pilot: 25 ETB each, 125 ETB total, one reservation each, and twelve hours? This remains financially disabled.',
  )) return;
  const requestId = crypto.randomUUID();
  const activeFrom = new Date(Date.now() + 5_000);
  const expiresAt = new Date(activeFrom.getTime() + 12 * 60 * 60 * 1_000);
  setBusy(pilotPrepareForm, true);
  setNotice('Preparing the fixed dormant TeleBirr pilot…');
  try {
    const response = await ownerRequest('/v1/owner/private-live-deposit-pilots/prepare', {
      method: 'POST',
      headers: pilotMutationHeaders(requestId),
      body: JSON.stringify({
        activeFrom: activeFrom.toISOString(),
        confirmation: 'owner_confirmed_fixed_telebirr_five_player_pilot',
        expiresAt: expiresAt.toISOString(),
        playerIds: [...selectedPilotPlayerIds].sort(),
        requestId,
      }),
    });
    if (response.status !== 201) throw new Error('pilot_prepare');
    const payload = await response.json();
    const pilot = validPilotStatus(payload && payload.pilot);
    if (!pilot || pilot.pilotStatus !== 'draft' || pilot.switchMode !== 'disabled' || pilot.financiallyActive) {
      throw new Error('pilot_prepare');
    }
    renderPilotStatus(pilot);
    setNotice('Fixed pilot prepared. Money remains disabled; review status before dry-run arming.');
  } catch (error) {
    if (!isSignedOutError(error)) {
      setNotice('Pilot preparation was rejected or unavailable. Readiness remains blocked; checking for an idempotent result…');
      await loadCurrentPilot();
    }
  } finally {
    setBusy(pilotPrepareForm, false);
    updatePilotPreparationAvailability();
    applyKemerbetQuarantineMutationBoundary();
  }
}

async function armFixedPilot() {
  if (!requirePilotDryRunMutation() || !currentPilot ||
      currentPilot.pilotStatus !== 'draft') return;
  if (!window.confirm(
    'Arm this pilot configuration in dry-run only? This must not enable payment verification, settlement, the executor, or KemerBet actions.',
  )) return;
  const requestId = currentPilot.pilotRevisionId;
  pilotArmButton.disabled = true;
  setNotice('Arming the dormant dry-run configuration…');
  try {
    const response = await ownerRequest('/v1/owner/private-live-deposit-pilots/' +
      encodeURIComponent(requestId) + '/arm', {
      method: 'POST',
      headers: pilotMutationHeaders(requestId),
      body: JSON.stringify({ confirmation: 'owner_confirmed_dry_run_only', requestId }),
    });
    if (!response.ok) throw new Error('pilot_arm');
    const payload = await response.json();
    const pilot = validPilotStatus(payload && payload.status);
    if (!pilot || pilot.pilotStatus !== 'armed' || pilot.switchMode !== 'dry_run' || pilot.financiallyActive) {
      throw new Error('pilot_arm');
    }
    renderPilotStatus(pilot);
    setNotice('Pilot configuration armed in dry-run. Every real-money switch remains disabled.');
  } catch (error) {
    if (!isSignedOutError(error)) {
      setNotice('Dry-run arm was rejected or unavailable. Checking the fail-closed status…');
      await loadCurrentPilot();
    }
  } finally {
    if (currentPilot) {
      pilotArmButton.disabled = !pilotDryRunMutationAllowed() ||
        currentPilot.pilotStatus !== 'draft' ||
        Date.parse(currentPilot.expiresAt) <= Date.now();
    }
    applyKemerbetQuarantineMutationBoundary();
  }
}

async function stopCurrentPilot() {
  if (!currentPilot) return;
  const requestId = currentPilot.pilotRevisionId;
  const reasonCode = pilotStopReason.value;
  if (!['owner_stop', 'provider_incident', 'parser_drift', 'execution_uncertainty', 'cap_review', 'pilot_complete'].includes(reasonCode) ||
      !window.confirm('Emergency-stop this pilot now? New verification, settlement, lease, and final-action authority will be disabled.')) return;
  pilotStopButton.disabled = true;
  setNotice('Applying the private-pilot emergency stop…');
  try {
    const response = await ownerRequest('/v1/owner/private-live-deposit-pilots/' +
      encodeURIComponent(requestId) + '/stop', {
      method: 'POST',
      headers: pilotMutationHeaders(requestId),
      body: JSON.stringify({ confirmation: 'owner_confirmed_emergency_stop', reasonCode, requestId }),
    });
    if (!response.ok) throw new Error('pilot_stop');
    const payload = await response.json();
    const pilot = validPilotStatus(payload && payload.pilot);
    if (!pilot || pilot.pilotStatus !== 'stopped' || pilot.switchMode !== 'disabled' || pilot.financiallyActive) {
      throw new Error('pilot_stop');
    }
    renderPilotStatus(pilot);
    setNotice('Emergency stop confirmed. The private pilot is disabled.');
  } catch (error) {
    if (!isSignedOutError(error)) {
      setNotice('Emergency-stop acknowledgement is unavailable. Retry the same stop immediately.');
      pilotStopButton.disabled = false;
    }
  } finally {
    applyKemerbetQuarantineMutationBoundary();
  }
}

async function loadOwnerPlayerQueues() {
  refreshRequestsButton.disabled = true;
  try {
    // Establish the KemerBet quarantine boundary before rendering any mutation control that can
    // change Player, receiver, readiness, or pilot state.
    await loadKemerbetAgentProfiles();
    // The Owner runtime has one database client. Load the receiving details needed by
    // Payment methods before the larger dashboard read burst can exhaust its queue.
    await loadReceivers();
    await loadPaymentMethods();
    await loadKemerbetRouteControl();
    await Promise.all([
      loadOnewinRouteControl(),
      loadBusinessMetrics(),
      loadSystemOverview(),
      loadPlayerRequests(),
      loadAssociationCandidates(),
      loadPlayerEligibility(),
      loadDepositIntake(),
      loadReceiverChangeReviews(),
      loadTelebirrFastAlerts(),
      loadSubmittedPaymentViews(true),
      loadOnewinPaymentReviews(true),
      loadCurrentPilot(),
      loadExecutionReadiness(),
      loadExecutionApprovals(),
      loadRoutineProcessing(),
      loadCompanionLookupStatus(),
      loadCompanionConnection(),
    ]);
  } finally {
    refreshRequestsButton.disabled = false;
    applyKemerbetQuarantineMutationBoundary();
  }
}

async function loadOwnerDashboardAfterAuthentication(successNotice) {
  loginPanel.hidden = true;
  ownerPanel.hidden = false;
  showOwnerView('home');
  updateRoutinePhonePairingAvailability();
  updateRoutineReceiptAvailability();
  setNotice(successNotice);
  try {
    await Promise.all([loadOwnerPlayerQueues(), loadSupportContact(), loadWithdrawalContact(), refreshPlatformPlay()]);
  } catch (error) {
    // Authentication and dashboard hydration are separate boundaries. A transient read failure
    // must not discard a valid, rotating Owner session or misreport it as a password failure.
    // ownerRequest already signs out on an actual 401/403 and marks that path with signed_out.
    if (!isSignedOutError(error)) {
      setNotice(
        'Owner authentication succeeded, but dashboard data is temporarily unavailable. ' +
        'Your session remains active; select Refresh to retry.',
      );
    }
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (loginForm.dataset.ownerBusy === 'true') return;
  setBusy(loginForm, true);
  setNotice('Signing in…');
  let failureNotice = 'Sign-in is temporarily unavailable. Please try again shortly.';
  let tokenRequest;
  try {
    const config = await loadOwnerAuthConfig();
    tokenRequest = await beginDeadlineFetch(
      config.supabaseUrl + '/auth/v1/token?grant_type=password',
      {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        headers: { apikey: config.publishableKey, 'content-type': 'application/json' },
        body: JSON.stringify({ email: loginForm.elements.email.value, password: passwordInput.value }),
        referrerPolicy: 'no-referrer',
      },
      OWNER_TOKEN_REQUEST_TIMEOUT_MS,
    );
    const response = tokenRequest.response;
    passwordInput.value = '';
    if (!response.ok) {
      // No error body is needed. Cancel it before releasing the deadline so a
      // stalled upstream body cannot outlive this rejected sign-in attempt.
      tokenRequest.deadline.cancel();
      if (response.status === 429) {
        failureNotice = 'Too many sign-in attempts. Wait before trying again; repeated attempts will not help.';
      } else if (response.status === 400 || response.status === 401 || response.status === 422) {
        failureNotice = 'Sign-in was not accepted. Check your Owner email and password, then try again.';
      }
      throw new Error('login');
    }
    const session = await tokenRequest.deadline.run(() => response.json());
    const parsedSession = validOwnerAuthSession(session);
    if (!parsedSession) {
      failureNotice = 'Supabase accepted sign-in but returned an unusable session. Refresh and try again.';
      throw new Error('session');
    }
    ownerAuthGeneration += 1;
    ownerAuthConfig = config;
    updateCompanionDevicePairingAvailability();
    updateCompanionLookupAvailability();
    applyOwnerAuthSession(session, true);
    await requestOwnerBrowserSession('start');
  } catch (error) {
    if (isSignedOutError(error)) {
      failureNotice = 'Owner access was not accepted for this sign-in. Sign in again to continue.';
    } else if (accessToken) {
      failureNotice = 'Sign-in succeeded, but secure Owner session setup is temporarily unavailable. Try again.';
    } else if (isOwnerTransportError(error)) {
      failureNotice = 'The sign-in connection was interrupted or took too long. Check your internet connection and try again. Your password was not changed.';
    }
    passwordInput.value = '';
    signOut(failureNotice);
    return;
  } finally {
    if (tokenRequest) tokenRequest.deadline.finish();
    setBusy(loginForm, false);
  }
  await loadOwnerDashboardAfterAuthentication(
    'Signed in. This tab stays active while you use the Owner page, up to seven days.',
  );
});

async function restoreOwnerSession() {
  const persisted = readPersistedOwnerSession();
  if (!persisted) return;
  setBusy(loginForm, true);
  setNotice('Restoring your Owner session…');
  try {
    const config = await loadOwnerAuthConfig();
    ownerAuthGeneration += 1;
    ownerAuthConfig = config;
    updateCompanionDevicePairingAvailability();
    updateCompanionLookupAvailability();
    ownerSessionExpiresAt = persisted.idleExpiresAt;
    ownerAbsoluteExpiresAt = persisted.absoluteExpiresAt;
    refreshToken = persisted.refreshToken;
    await refreshOwnerSession();
    await requestOwnerBrowserSession('check');
  } catch (error) {
    if (isSignedOutError(error)) {
      if (refreshToken || readPersistedOwnerSession()) {
        signOut('Your saved Owner session was rejected or expired. Sign in again to continue.');
      }
    } else {
      scheduleOwnerRefreshRetry();
      setNotice(
        'Your saved Owner session is temporarily unreachable. Its idle deadline remains ' +
          'saved in this tab; reload or wait for the automatic retry.',
      );
    }
    return;
  } finally {
    setBusy(loginForm, false);
  }
  await loadOwnerDashboardAfterAuthentication('Owner session restored after reload.');
}

logoutButton.addEventListener('click', async () => {
  if (currentKemerbetSession?.active) await stopKemerbetSession({ confirm: false });
  const config = ownerAuthConfig;
  const token = accessToken;
  if (config && token) {
    await deadlineFetch(
      config.supabaseUrl + '/auth/v1/logout?scope=local',
      {
        method: 'POST', cache: 'no-store', credentials: 'omit',
        headers: { apikey: config.publishableKey, authorization: 'Bearer ' + token },
        referrerPolicy: 'no-referrer',
      },
      OWNER_TOKEN_REQUEST_TIMEOUT_MS,
    ).catch(() => undefined);
  }
  signOut();
});
ownerStaySignedIn.addEventListener('click', recordOwnerActivity);
for (const eventType of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  document.addEventListener(eventType, (event) => {
    if (event.isTrusted === true) recordOwnerActivity();
  });
}
refreshRequestsButton.addEventListener('click', loadOwnerPlayerQueues);
receiverChangeReviewRefresh.addEventListener('click', () => loadReceiverChangeReviews());
receiverChangeReviewOlder.addEventListener('click', () => {
  if (receiverChangeReviewCursor) loadReceiverChangeReviews(receiverChangeReviewCursor);
});
supportContactRefresh.addEventListener('click', loadSupportContact);
supportContactUsername.addEventListener('input', () => {
  supportContactDirty = true;
  supportContactConfirmation.checked = false;
  setSupportContactFeedback('');
  renderSupportContactPreview();
});
supportContactConfirmation.addEventListener('change', updateSupportContactControls);
supportContactClear.addEventListener('click', () => {
  if (supportContactSaving) return;
  supportContactUsername.value = '';
  supportContactDirty = true;
  supportContactConfirmation.checked = false;
  setSupportContactFeedback('Draft cleared. Confirm and save to disable the public contact. Nothing has been saved yet.');
  renderSupportContactPreview();
  supportContactConfirmation.focus();
});
supportContactForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveSupportContact();
});
kemerbetSigninForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveKemerbetSignin();
});
withdrawalContactRefresh.addEventListener('click', loadWithdrawalContact);
withdrawalContactUsername.addEventListener('input', () => {
  withdrawalContactDirty = true;
  withdrawalContactConfirmation.checked = false;
  setWithdrawalContactFeedback('');
  renderWithdrawalContactPreview();
});
withdrawalContactConfirmation.addEventListener('change', updateWithdrawalContactControls);
withdrawalContactClear.addEventListener('click', () => {
  if (withdrawalContactSaving) return;
  withdrawalContactUsername.value = '';
  withdrawalContactDirty = true;
  withdrawalContactConfirmation.checked = false;
  setWithdrawalContactFeedback('Draft cleared. Confirm and save to disable the withdrawal link. Nothing has been saved yet.');
  renderWithdrawalContactPreview();
  withdrawalContactConfirmation.focus();
});
withdrawalContactForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveWithdrawalContact();
});
platformPlayRefresh.addEventListener('click', refreshPlatformPlay);
platformPlayPlatform.addEventListener('change', () => selectPlatformPlay(platformPlayPlatform.value));
platformPlayUrl.addEventListener('input', () => {
  platformPlayDirty = true;
  platformPlayConfirmation.checked = false;
  setPlatformPlayFeedback('');
  renderPlatformPlayPreview();
});
platformPlayConfirmation.addEventListener('change', updatePlatformPlayControls);
platformPlayClear.addEventListener('click', () => {
  if (platformPlaySaving) return;
  platformPlayUrl.value = '';
  platformPlayDirty = true;
  platformPlayConfirmation.checked = false;
  setPlatformPlayFeedback('Draft cleared. Confirm and save to disable Play. Nothing has been saved yet.');
  renderPlatformPlayPreview();
  platformPlayConfirmation.focus();
});
platformPlayForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await savePlatformPlay();
});
kemerbetReadinessCohortConfirmation.addEventListener(
  'change',
  updateKemerbetReadinessCohortAvailability,
);
kemerbetReadinessCohortForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await prepareKemerbetReadinessCohort();
});
receiverRefreshButton.addEventListener('click', loadReceivers);
paymentMethodsRefresh.addEventListener('click', loadPaymentMethods);
kemerbetRouteRefresh.addEventListener('click', () => void loadKemerbetRouteControl());
kemerbetRouteToggle.addEventListener('click', () => void setKemerbetRouteControl());
depositAvailabilityToggle.addEventListener('click', () => void setDepositAvailability());
onewinRouteRefresh.addEventListener('click', () => void loadOnewinRouteControl());
onewinRouteToggle.addEventListener('click', () => void setOnewinRouteControl());
receiverForm.elements.providerCode.addEventListener('change', updateReceiverAccountReferenceFormat);
updateReceiverAccountReferenceFormat();
receiverForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await rotateReceiver();
});
receiverDisplayNameForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveReceiverCustomerDisplayName();
});
if (cbeUpgradeForm) cbeUpgradeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await upgradeCbeBirrReceiverProtection();
});
kemerbetAgentRefreshButton.addEventListener('click', loadKemerbetAgentProfiles);
kemerbetAgentProfileForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await prepareKemerbetAgentProfile();
});
kemerbetSessionConfirmation.addEventListener('change', () => {
  kemerbetSessionStartButton.disabled = !privateKemerbetSessionMutationAllowed() ||
    !activeKemerbetAgentProfileId ||
    currentKemerbetSession?.phase !== 'idle';
});
kemerbetSessionStartButton.addEventListener('click', startKemerbetSession);
kemerbetSessionStopButton.addEventListener('click', () => stopKemerbetSession());
kemerbetSessionCanvas.addEventListener('pointerdown', (event) => {
  if (!privateKemerbetSessionMutationAllowed() || !currentKemerbetSession?.active ||
      currentKemerbetSession.phase !== 'login_required' ||
      displayedKemerbetSessionGeneration !== currentKemerbetSession.generation ||
      displayedKemerbetFrameSequence < 1) return;
  event.preventDefault();
  kemerbetSessionCanvas.focus();
  const bounds = kemerbetSessionCanvas.getBoundingClientRect();
  const x = Math.max(0, Math.min(1279,
    Math.floor((event.clientX - bounds.left) * kemerbetSessionCanvas.width / bounds.width)));
  const y = Math.max(0, Math.min(719,
    Math.floor((event.clientY - bounds.top) * kemerbetSessionCanvas.height / bounds.height)));
  flushKemerbetPendingText();
  queueKemerbetSessionInput({ kind: 'pointer', x, y });
});
kemerbetSessionCanvas.addEventListener('keydown', (event) => {
  if (!privateKemerbetSessionMutationAllowed() || !currentKemerbetSession?.active ||
      currentKemerbetSession.phase !== 'login_required' ||
      displayedKemerbetSessionGeneration !== currentKemerbetSession.generation ||
      displayedKemerbetFrameSequence < 1 ||
      event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  const accepted = ['Backspace', 'Delete', 'Enter', 'Escape', 'Tab'].includes(event.key) ||
    (/^[\\u0020-\\u007e]$/.test(event.key) && event.key !== '\u0060');
  if (!accepted) return;
  event.preventDefault();
  if (/^[\u0020-\u007e]$/.test(event.key) && event.key !== '\u0060') {
    bufferKemerbetSessionText(event.key);
    return;
  }
  flushKemerbetPendingText();
  queueKemerbetSessionInput({ key: event.key, kind: 'key' });
});
pilotConfirmation.addEventListener('change', updatePilotPreparationAvailability);
pilotPrepareForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await prepareFixedPilot();
});
pilotRefreshButton.addEventListener('click', loadCurrentPilot);
executionReadinessRefresh.addEventListener('click', loadExecutionReadiness);
executionApprovalsRefresh.addEventListener('click', loadExecutionApprovals);
routineProcessingRefresh.addEventListener('click', loadRoutineProcessing);
routinePhoneChallengeConfirmation.addEventListener('change', updateRoutinePhonePairingAvailability);
routineReceiptConfirmation.addEventListener('change', updateRoutineReceiptAvailability);
routineReceiptButton.addEventListener('click', retrieveRoutineReceipt);
routineRevokeConfirmation.addEventListener('change', updateRoutineReceiptAvailability);
routineRevokeButton.addEventListener('click', revokeRoutinePhoneEnrollment);
routinePhonesLoadButton.addEventListener('click', loadRoutinePhones);
routinePhonesSelect.addEventListener('change', () => {
  routineRevokeConfirmation.checked = false;
  updateRoutineReceiptAvailability();
});
routineReceiptCopy.addEventListener('click', async () => {
  if (!accessToken || !routineEnrollmentReceipt ||
      Date.parse(routineEnrollmentReceipt.validUntil) <= Date.now()) {
    clearRoutineReceipt(); return;
  }
  try {
    await navigator.clipboard.writeText(routineEnrollmentReceipt.receiptPackage);
    setNotice('Signed no-money receipt copied. Paste it directly into the paired phone app.');
  } catch {
    setNotice('Copy unavailable. Select the displayed receipt and transfer it directly to the paired phone.');
  }
});
routinePhoneProofConfirmation.addEventListener('change', updateRoutinePhonePairingAvailability);
receiverSmsCodeButton.addEventListener('click', async () => {
  if (!accessToken || receiverSmsCodeBusy) return;
  const generation = ownerAuthGeneration;
  receiverSmsCodeBusy = true;
  updateRoutinePhonePairingAvailability();
  receiverSmsCodeStatus.textContent = 'Creating pairing code…';
  receiverSmsCodeValue.textContent = '';
  receiverSmsCodeWrap.hidden = true;
  try {
    const requestId = crypto.randomUUID();
    const response = await ownerRequest('/v1/owner/receiver-sms-pairing-code', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-fetanagent-owner-csrf': 'owner-routine-telebirr-pairing-v1',
        'x-idempotency-key': requestId,
      },
      body: JSON.stringify({ confirmation: 'owner_confirmed_receiver_sms_pairing_code', requestId }),
    });
    if (!accessToken || ownerAuthGeneration !== generation) return;
    if (response.status !== 201) throw new Error('pairing_code_unavailable');
    const result = await response.json();
    if (!result || typeof result !== 'object' || Array.isArray(result) ||
        Object.keys(result).join(',') !== 'code' ||
        typeof result.code !== 'string' ||
        !/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/.test(result.code))
      throw new Error('pairing_code_invalid');
    receiverSmsCodeValue.textContent = result.code;
    receiverSmsCodeWrap.hidden = false;
    receiverSmsCodeStatus.textContent = 'Enter this code in the SMS Verifier app. It stays valid until used or replaced.';
  } catch (error) {
    if (accessToken && ownerAuthGeneration === generation && !isSignedOutError(error))
      receiverSmsCodeStatus.textContent = 'Pairing code could not be created. Try again.';
  } finally {
    receiverSmsCodeBusy = false;
    updateRoutinePhonePairingAvailability();
  }
});
receiverSmsCodeCopy.addEventListener('click', async () => {
  const code = receiverSmsCodeValue.textContent;
  if (!accessToken || !/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/.test(code)) return;
  try {
    await navigator.clipboard.writeText(code);
    receiverSmsCodeStatus.textContent = 'Code copied. Enter it in the SMS Verifier app.';
  } catch {
    receiverSmsCodeStatus.textContent = 'Copy unavailable. Enter the displayed code in the SMS Verifier app.';
  }
});
routinePhoneProofInput.addEventListener('input', updateRoutinePhonePairingAvailability);
routinePhoneChallengeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await issueRoutinePhoneChallenge();
});
routinePhoneProofForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await submitRoutinePhoneProof();
});
routinePhoneChallengeCopy.addEventListener('click', async () => {
  if (!routinePhonePairing || Date.parse(routinePhonePairing.expiresAt) <= Date.now()) return;
  try {
    await navigator.clipboard.writeText(routinePhonePairing.challengePackage);
    setNotice('Routine challenge copied. Paste it directly into the dedicated phone app before expiry.');
  } catch {
    setNotice('Copy unavailable. Select the displayed challenge and transfer it directly to the phone.');
  }
});
routineProcessingSave.addEventListener('click', () => mutateRoutineProcessing('save'));
routineProcessingStop.addEventListener('click', () => mutateRoutineProcessing('stop'));
pilotArmButton.addEventListener('click', armFixedPilot);
pilotStopButton.addEventListener('click', stopCurrentPilot);
companionDevicePairingConfirmation.addEventListener(
  'change',
  updateCompanionDevicePairingAvailability,
);
companionDevicePairingForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await issueCompanionDevicePairing();
});
companionLookupConfirmation.addEventListener('change', updateCompanionLookupAvailability);
companionLookupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await issueCompanionLookup();
});
companionDevicePairingCopyButton.addEventListener('click', async () => {
  if (!currentCompanionDevicePairing ||
      Date.parse(currentCompanionDevicePairing.expiresAt) <= Date.now()) {
    updateCompanionDevicePairingAvailability();
    return;
  }
  try {
    await navigator.clipboard.writeText(currentCompanionDevicePairing.pairingPackage);
    setNotice(
      'Windows pairing package copied. Paste it only into the local FetanAgent Companion launcher.',
    );
  } catch {
    setNotice(
      'Copy was unavailable. Select the displayed package and paste it only into the local FetanAgent Companion launcher.',
    );
  }
});
companionDevicePairingClearButton.addEventListener('click', () => {
  if (!currentCompanionDevicePairing) return;
  clearCompanionDevicePairingPackage();
  updateCompanionDevicePairingAvailability();
  setNotice(
    'The Windows pairing package was cleared from this page. Its request ID is retained until expiry so a confirmed retry can recover only the same package.',
  );
});
telebirrDevicePairingConfirmation.addEventListener(
  'change',
  updateTelebirrDevicePairingAvailability,
);
telebirrDevicePairingForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await issueTelebirrDevicePairing();
});
telebirrDevicePairingCopyButton.addEventListener('click', async () => {
  if (!currentTelebirrDevicePairing ||
      Date.parse(currentTelebirrDevicePairing.expiresAt) <= Date.now()) {
    updateTelebirrDevicePairingAvailability();
    return;
  }
  try {
    await navigator.clipboard.writeText(currentTelebirrDevicePairing.pairingPackage);
    setNotice('Pairing package copied. Paste it only into the dedicated FetanAgent Android app.');
  } catch {
    setNotice('Copy was unavailable. Select the displayed package and paste it only into the phone.');
  }
});
telebirrDevicePairingClearButton.addEventListener('click', () => {
  if (!currentTelebirrDevicePairing) return;
  clearTelebirrDevicePairingPackage();
  updateTelebirrDevicePairingAvailability();
  setNotice(
    'The package was cleared from this page. Its request ID is retained until expiry so a confirmed retry can recover only the same package.',
  );
});
void restoreOwnerSession();
`;

export function ownerDashboardPublicConfig(
  runtime: Extract<OwnerControlRuntimeConfig, { enabled: true }>,
) {
  return {
    companionDevicePairingConfigured: runtime.companionDevicePairing.configured,
    deploymentTarget: runtime.deploymentTarget,
    publishableKey: runtime.publishableKey,
    supabaseUrl: runtime.supabaseUrl,
    telebirrDevicePairingConfigured: runtime.devicePairing.configured,
  } as const;
}

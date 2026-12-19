/**
 * Browser half of dsh-portal: the Portal listeners page for the existing DSH
 * Web GUI. It shows the listener status and allowlist in a read-only view and
 * adds an explicit Edit mode for the listener configuration.
 *
 * This is a classic script, not an ES module. The shell evaluates it and the
 * module loader materialises the factory on first import. The factory requires
 * only `react` and `react-dom` from the shell's module table, the shared
 * baseline the host popups already use, so the panel adds no dependency, no
 * iframe and no DOM outside its own component and document-level popup. The
 * matching Host half is `src/index.js`, which registers the token-free route
 * this panel polls.
 */
window.__ModuleLoader__.load({
  id: '@lucasholik/dsh-portal',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')

    /** Dictionary namespace owned by this plugin. */
    const NS = 'dsh-portal'
    /** Same-origin route registered by the Host half. */
    const STATUS_PATH = '/api/dsh-portal/status'
    /** Same-origin route that reads and saves the listener configuration. */
    const CONFIG_PATH = '/api/dsh-portal/config'
    /** Refresh cadence while the panel is mounted. */
    const POLL_INTERVAL_MS = 5_000
    /** How long one read may take before it is aborted and retried later. */
    const READ_TIMEOUT_MS = 10_000
    /** How long a save may take before its response is treated as lost. */
    const SAVE_TIMEOUT_MS = 20_000
    /** How often a confirmed save checks configuration and status during a restart. */
    const RESTART_POLL_MS = 1_500
    /** How long the form waits for the listeners to report after a save. */
    const RESTART_TIMEOUT_MS = 30_000

    /** English copy for every visible string. */
    const en = {
      tab: 'Portal listeners',
      title: 'Portal listeners',
      intro: "View this plugin's listeners and who may reach them, or edit the configuration.",
      helpTitle: 'How listeners work',
      helpMachine:
        'A listener is an address and port on this machine that serves the running DeepSeek Harness GUI. Other devices connect to it with a browser.',
      helpAddress:
        'Enter an address on this machine, not the phone or other client: 127.0.0.1 for tailscale serve, a tailnet address, or a LAN address.',
      helpAccess:
        'Anyone who can reach a listener has owner access, so keep it on loopback or a private network. With no allow rules every address that can reach the port is allowed; rules are IPv4 or IPv6 addresses or CIDRs, and behind tailscale serve every client appears as 127.0.0.1, so use tailnet ACLs.',
      refresh: 'Refresh',
      refreshing: 'Refreshing',
      loading: 'Loading listener status...',
      unavailable:
        "The Portal is not active, or no listener is configured. Check the profile's cordis.patch.yml and the Host log.",
      error: 'The listener status could not be loaded. Use Refresh to try again.',
      stale: 'Status could not be refreshed.',
      lastGood: 'Showing the last good reading from',
      updated: 'Updated',
      empty: 'No listeners are configured.',
      stateStarting: 'Starting',
      stateListening: 'Listening',
      stateRetrying: 'Retrying',
      stateFailed: 'Failed',
      stateClosed: 'Closed',
      stateUnknown: 'Unknown',
      lastErrorLabel: 'Last error',
      lastErrorHint: 'From the most recent failed attempt.',
      recoveredLabel: 'Recovered',
      recoveredHint: 'An earlier attempt failed; the listener is up now.',
      noError: 'No errors recorded.',
      allowedLabel: 'Allowed clients',
      allAddresses: 'All addresses',
      footer:
        "Listener changes are saved to the profile's configuration and restart the Portal; without a configuration editor, edit cordis.patch.yml and reload the Host.",
      indicatorLoading: 'Portal checking status',
      indicatorActive: 'Portal active',
      indicatorPartlyActive: 'Portal partly active',
      indicatorUnavailable: 'Portal unavailable',
      indicatorNotConfigured: 'Portal not configured',
      indicatorStatusUnavailable: 'Portal status unavailable',
      indicatorRestarting: 'Portal restarting',
      indicatorListenerSingular: 'listener',
      indicatorListenerPlural: 'listeners',
      indicatorDetailsLabel: 'Listener details',
      indicatorDetailsUnavailable: 'Listener details are not available yet.',
      indicatorNotConfiguredDetail: 'No listeners configured.',
      editListeners: 'Edit listeners',
      editorTitle: 'Listener configuration',
      editorLoading: 'Loading listener configuration...',
      editorMissing:
        'The configuration route is not available. The Portal may be inactive or this Host may not provide listener editing.',
      editorFailed: 'The listener configuration could not be loaded. Use Reload to try again.',
      editorUnavailableEditor:
        "The Host does not provide a configuration editor, so listeners cannot be edited here. Edit the profile's cordis.patch.yml and reload the Host.",
      editorUnavailableEntry:
        'The running plugin entry is unavailable, so listeners cannot be edited here. Reload the Host and try again.',
      editorUnavailableUnknown: 'Listener editing is unavailable on this Host.',
      reload: 'Reload',
      reloading: 'Reloading',
      close: 'Close',
      listenerHeading: 'Listener',
      fieldAddress: 'Address',
      fieldAddressHint:
        'An address on this machine, for example 127.0.0.1, a tailnet address or a LAN address.',
      fieldPort: 'Port',
      allowHint:
        'Addresses or CIDRs that may reach this listener. With no rules, every address is allowed.',
      addRule: 'Add rule',
      ruleLabel: 'Rule',
      removeRule: 'Remove rule',
      tlsToggle: 'Use TLS (HTTPS)',
      tlsHint: 'Host paths to a PEM certificate chain and its matching private key.',
      tlsCertificate: 'TLS certificate file',
      tlsKey: 'TLS private key file',
      addListener: 'Add listener',
      removeListener: 'Remove listener',
      save: 'Save',
      saving: 'Saving',
      cancel: 'Cancel',
      unsaved: 'Unsaved changes',
      restartNote:
        'Saving restarts the Portal. Clients on its listeners briefly disconnect and reconnect.',
      confirmHeading: 'Confirm destructive changes',
      confirmSave: 'Save and restart',
      destructiveRemoved: 'Removing listeners: ',
      destructiveRebound: 'Changing the endpoint of existing listeners: ',
      destructiveReboundTarget: 'to',
      destructiveTls: 'Changing TLS settings on: ',
      restartImpact:
        'Saving restarts the Portal. Clients connected to these endpoints will disconnect and reconnect.',
      pendingState: 'Pending',
      fieldAddressRequired: 'Enter an address.',
      fieldPortInvalid: 'Enter a port from 1 to 65535.',
      fieldAllowRequired: 'Enter an address or CIDR, or remove this rule.',
      fieldCertRequired: 'Enter the TLS certificate file path.',
      fieldKeyRequired: 'Enter the TLS key file path.',
      clientErrorsSummary: 'Check the highlighted fields and try again.',
      saveRejected:
        'The listener configuration was not saved. Fix the highlighted fields and try again.',
      fixErrorsNext: 'Fix the highlighted fields, then save again.',
      overrideError:
        'The listener configuration is overridden by a higher layer, such as a home patch or command-line overlay, so this page cannot change it.',
      overrideNext: 'Change the listeners in that higher layer, then Reload.',
      conflictError:
        'The listener configuration changed since this form loaded it. Nothing was overwritten.',
      conflictNext: 'Reload to load the current configuration before saving again.',
      activationError:
        'The Host could not activate the new listeners, so the previous configuration was kept.',
      activationNext: 'Check the Host log, adjust the listeners and try again.',
      saveUnavailable:
        'Listener editing is no longer available on this Host, so nothing was saved.',
      saveUnavailableNext: 'Reload to check whether the configuration editor is available again.',
      saveFailed: 'The listener configuration could not be saved.',
      saveFailedNext:
        'Reload the configuration and try again. If the problem persists, check the Host log.',
      unconfirmedError:
        'The save outcome could not be confirmed. The connection was lost before the Host answered, and the configuration does not show the saved listeners.',
      unconfirmedNext: 'Reload to check the current configuration before saving again.',
      reloadError: 'The listener configuration could not be reloaded.',
      reloadErrorNext: 'Try Reload again; the draft has been kept.',
      restartingNotice:
        'Changes saved. The Portal is restarting; the listeners will report again shortly.',
      restartRecovered: 'The Portal has restarted and the listeners are reporting again.',
      restartTimeout: 'The Portal has not reported back after the save. Check the Host log.',
      restartConflict:
        'The listener configuration changed while the Portal was restarting. Reload to see the current configuration.',
      editorEmpty: 'No listeners are configured. Add a listener to start the Portal.',
    }

    /** Map a supervisor state to its dictionary key. */
    const STATE_KEYS = {
      starting: 'stateStarting',
      listening: 'stateListening',
      retrying: 'stateRetrying',
      failed: 'stateFailed',
      closed: 'stateClosed',
    }

    /**
     * A successful snapshot is kept across failures so a blip never wipes the
     * last good reading.
     *
     * @typedef {object} PortalView
     * @property {'loading' | 'ready' | 'unavailable' | 'error'} status
     * @property {Record<string, unknown>[]} listeners
     * @property {number | null} updatedAt
     * @property {boolean} stale
     * @property {boolean} pending
     * @property {boolean} restarting
     * @property {'missing' | 'error' | null} reason
     */

    /** Styles for the panel, rendered inside the component so unmount removes them. */
    const STYLE = `
      .dsh-portal-panel {
        display: flex;
        flex-direction: column;
        gap: 14px;
        width: 100%;
        max-width: 760px;
        color: var(--dsw-alias-label-primary);
      }
      .dsh-portal-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dsh-portal-title {
        margin: 0;
        font-size: 16px;
        font-weight: 600;
        line-height: 24px;
      }
      .dsh-portal-refresh {
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 8px;
        padding: 5px 12px;
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        line-height: 20px;
        cursor: pointer;
      }
      .dsh-portal-refresh:active {
        background: var(--dsw-alias-interactive-bg-hover);
      }
      @media (hover: hover) {
        .dsh-portal-refresh:hover {
          background: var(--dsw-alias-interactive-bg-hover);
        }
      }
      .dsh-portal-refresh:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .dsh-portal-refresh:disabled {
        cursor: default;
      }
      .dsh-portal-intro,
      .dsh-portal-message,
      .dsh-portal-footer {
        margin: 0;
        font-size: 13px;
        line-height: 20px;
        color: var(--dsw-alias-label-tertiary);
        overflow-wrap: anywhere;
      }
      .dsh-portal-help {
        display: flex;
        flex-direction: column;
        gap: 6px;
        min-width: 0;
        margin: 0;
        padding: 10px 12px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
      }
      .dsh-portal-help-title {
        margin: 0;
        color: var(--dsw-alias-label-primary);
        font-size: 13px;
        font-weight: 600;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-help-text {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .dsh-portal-message-error {
        color: var(--dsw-alias-state-error-primary);
      }
      .dsh-portal-live {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .dsh-portal-updated,
      .dsh-portal-stale {
        margin: 0;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
        overflow-wrap: anywhere;
      }
      .dsh-portal-list {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .dsh-portal-listener {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 12px;
        padding: 12px 14px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dsh-portal-listener-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .dsh-portal-target {
        font-size: 14px;
        font-weight: 600;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 999px;
        padding: 1px 8px;
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
        white-space: nowrap;
      }
      .dsh-portal-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--dsw-alias-label-tertiary);
        flex: 0 0 auto;
      }
      .dsh-portal-dot[data-state='listening'] {
        background: var(--dsw-alias-state-success-primary);
      }
      .dsh-portal-dot[data-state='starting'],
      .dsh-portal-dot[data-state='retrying'] {
        background: var(--dsw-alias-state-warn-primary);
      }
      .dsh-portal-dot[data-state='failed'] {
        background: var(--dsw-alias-state-error-primary);
      }
      .dsh-portal-details {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: 6px 12px;
        margin: 0;
      }
      .dsh-portal-label {
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
      }
      .dsh-portal-value {
        margin: 0;
        min-width: 0;
        font-size: 13px;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-error {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .dsh-portal-error-code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        line-height: 18px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-error-code[data-tone='error'] {
        color: var(--dsw-alias-state-error-primary);
      }
      .dsh-portal-error-code[data-tone='recovered'] {
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-portal-error-message {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .dsh-portal-hint {
        margin: 0;
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
      }
      .dsh-portal-no-error {
        margin: 0;
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-portal-rules {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .dsh-portal-rule {
        overflow-wrap: anywhere;
      }
      .dsh-portal-footer {
        border-top: 0.5px solid var(--dsw-alias-border-l2);
        padding-top: 10px;
      }
      .dsh-portal-header-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .dsh-portal-button {
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 8px;
        padding: 5px 12px;
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        line-height: 20px;
        cursor: pointer;
      }
      .dsh-portal-button:active {
        background: var(--dsw-alias-interactive-bg-hover);
      }
      @media (hover: hover) {
        .dsh-portal-button:hover {
          background: var(--dsw-alias-interactive-bg-hover);
        }
      }
      .dsh-portal-button:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .dsh-portal-button:disabled {
        cursor: default;
        opacity: 0.6;
      }
      .dsh-portal-editor {
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-width: 0;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 12px;
        padding: 12px 14px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dsh-portal-editor-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dsh-portal-editor-title {
        margin: 0;
        font-size: 14px;
        font-weight: 600;
        line-height: 20px;
      }
      .dsh-portal-editor-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .dsh-portal-editor-message,
      .dsh-portal-editor-notice,
      .dsh-portal-editor-empty {
        margin: 0;
        font-size: 13px;
        line-height: 20px;
        color: var(--dsw-alias-label-tertiary);
        overflow-wrap: anywhere;
      }
      .dsh-portal-editor-list {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
        margin: 0;
        padding: 0;
      }
      .dsh-portal-listener-fieldset {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
        margin: 0;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 10px;
        padding: 10px 12px;
        background: var(--dsw-alias-bg-base);
      }
      .dsh-portal-listener-fieldset[aria-invalid='true'] {
        border-color: var(--dsw-alias-state-error-primary);
      }
      .dsh-portal-listener-legend {
        padding: 0 4px;
        font-size: 13px;
        font-weight: 600;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-listener-status {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .dsh-portal-field-row {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        min-width: 0;
      }
      .dsh-portal-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
        flex: 1 1 160px;
      }
      .dsh-portal-field-wide {
        flex-basis: 240px;
      }
      .dsh-portal-field-label {
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
        overflow-wrap: anywhere;
      }
      .dsh-portal-input {
        width: 100%;
        box-sizing: border-box;
        min-width: 0;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 6px;
        padding: 5px 8px;
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        line-height: 20px;
      }
      .dsh-portal-input:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 1px;
      }
      .dsh-portal-input[aria-invalid='true'] {
        border-color: var(--dsw-alias-state-error-primary);
      }
      .dsh-portal-input:disabled {
        opacity: 0.6;
      }
      .dsh-portal-field-hint {
        margin: 0;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-tertiary);
        overflow-wrap: anywhere;
      }
      .dsh-portal-field-error {
        margin: 0;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-state-error-primary);
        overflow-wrap: anywhere;
      }
      .dsh-portal-checkbox-row {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .dsh-portal-checkbox {
        width: 16px;
        height: 16px;
        margin: 0;
        accent-color: var(--dsw-alias-state-business-primary);
      }
      .dsh-portal-checkbox-label {
        font-size: 13px;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-allowlist {
        display: flex;
        flex-direction: column;
        gap: 6px;
        min-width: 0;
        border-radius: 8px;
      }
      .dsh-portal-allowlist[aria-invalid='true'] {
        outline: 1px solid var(--dsw-alias-state-error-primary);
        outline-offset: 2px;
      }
      .dsh-portal-allow-rule {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 8px;
        min-width: 0;
      }
      .dsh-portal-allow-rule .dsh-portal-field {
        flex: 1 1 200px;
      }
      .dsh-portal-form-alert {
        display: flex;
        flex-direction: column;
        gap: 4px;
        margin: 0;
        padding: 8px 10px;
        border: 0.5px solid var(--dsw-alias-state-error-primary);
        border-radius: 8px;
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-state-error-primary);
        font-size: 13px;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-form-alert-text {
        margin: 0;
      }
      .dsh-portal-form-alert-next {
        margin: 0;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-portal-confirm {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px;
        border: 0.5px solid var(--dsw-alias-state-warn-primary);
        border-radius: 10px;
        background: var(--dsw-alias-bg-base);
      }
      .dsh-portal-confirm-title {
        margin: 0;
        font-size: 13px;
        font-weight: 600;
        line-height: 20px;
      }
      .dsh-portal-confirm-line {
        margin: 0;
        font-size: 13px;
        line-height: 20px;
        color: var(--dsw-alias-label-secondary);
        overflow-wrap: anywhere;
      }
      @media (max-width: 480px) {
        .dsh-portal-details {
          grid-template-columns: minmax(0, 1fr);
          gap: 2px;
        }
        .dsh-portal-value + .dsh-portal-label {
          margin-top: 6px;
        }
        .dsh-portal-field,
        .dsh-portal-allow-rule .dsh-portal-field {
          flex-basis: 100%;
        }
        .dsh-portal-editor {
          padding: 10px;
        }
        .dsh-portal-help {
          padding: 10px;
        }
      }
    `

    /** Styles for the composer indicator, rendered inside the indicator so unmount removes them. */
    const INDICATOR_STYLE = `
      .dsh-portal-indicator {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 8px;
        min-width: 0;
        padding: 0;
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
      }
      .dsh-portal-indicator-toggle {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex: 1 1 100%;
        min-width: 0;
        margin: 0;
        padding: 2px 0;
        border: 0;
        border-radius: 4px;
        background: none;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .dsh-portal-indicator-toggle:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .dsh-portal-indicator-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--dsw-alias-label-tertiary);
        flex: 0 0 auto;
      }
      .dsh-portal-indicator-dot[data-tone='neutral'] {
        background: var(--dsw-alias-label-tertiary);
      }
      .dsh-portal-indicator-dot[data-tone='success'] {
        background: var(--dsw-alias-state-success-primary);
      }
      .dsh-portal-indicator-dot[data-tone='warn'] {
        background: var(--dsw-alias-state-warn-primary);
      }
      .dsh-portal-indicator-dot[data-tone='error'] {
        background: var(--dsw-alias-state-error-primary);
      }
      .dsh-portal-indicator-label {
        color: var(--dsw-alias-label-secondary);
        font-weight: 500;
        overflow-wrap: anywhere;
      }
      .dsh-portal-indicator-dialog {
        position: fixed;
        z-index: 1100;
        box-sizing: border-box;
        width: max-content;
        min-width: min(300px, calc(100vw - 24px));
        max-width: min(440px, calc(100vw - 24px));
        padding: 16px;
        border: 0;
        border-radius: var(--dsw-radius-lg);
        background: var(--dsw-specific-menu);
        backdrop-filter: var(--dsw-menu-backdrop-filter);
        --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
        box-shadow: var(--dsw-elevation-prominent);
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
        cursor: default;
        max-height: calc(100dvh - 12px - max(12px, var(--dsh-frame-overlay-top, 12px)));
        overflow-x: hidden;
        overflow-y: auto;
        --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
        --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
        position-area: none;
        top: max(12px, var(--dsh-frame-overlay-top, 12px));
        bottom: calc(anchor(top) + 8px);
        left: anchor(left);
        right: 12px;
        position-try-fallbacks: --dsh-portal-stat-window, --dsh-portal-stat-opposite, --dsh-portal-stat-wide-opposite, --dsh-portal-stat-tall, --dsh-portal-stat-viewport;
        align-self: end;
        justify-self: start;
        height: fit-content;
        min-height: 0;
        margin: 0;
      }
      .dsh-portal-indicator-heading {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 16px;
        margin-bottom: 8px;
        color: var(--dsw-alias-label-primary);
        font-weight: 500;
      }
      .dsh-portal-indicator-title {
        margin: 0;
        font: inherit;
      }
      .dsh-portal-indicator-count {
        margin: 0;
        color: var(--dsw-alias-label-primary);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .dsh-portal-indicator-rule {
        margin-bottom: 10px;
        border-top: 0.5px solid var(--dsw-alias-border-l2);
      }
      .dsh-portal-indicator-stale,
      .dsh-portal-indicator-message {
        margin: 0;
        color: var(--dsw-alias-label-tertiary);
      }
      .dsh-portal-indicator-stale {
        margin-bottom: 8px;
      }
      .dsh-portal-indicator-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .dsh-portal-indicator-listener {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        gap: 2px 12px;
        min-width: 0;
      }
      .dsh-portal-indicator-target {
        color: var(--dsw-alias-label-secondary);
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      .dsh-portal-indicator-listener-state {
        color: var(--dsw-alias-label-tertiary);
      }
      @position-try --dsh-portal-stat-window {
        position-area: none;
        top: max(12px, var(--dsh-frame-overlay-top, 12px));
        bottom: calc(anchor(top) + 8px);
        left: 12px;
        right: 12px;
        margin: 0;
        align-self: safe end;
        justify-self: safe end;
      }
      @position-try --dsh-portal-stat-opposite {
        top: calc(anchor(bottom) + 8px);
        bottom: 12px;
        align-self: start;
      }
      @position-try --dsh-portal-stat-wide-opposite {
        top: calc(anchor(bottom) + 8px);
        bottom: 12px;
        left: 12px;
        right: 12px;
        align-self: start;
        justify-self: safe end;
      }
      @position-try --dsh-portal-stat-tall {
        position-area: none;
        top: max(12px, var(--dsh-frame-overlay-top, 12px));
        bottom: 12px;
        left: anchor(left);
        right: 12px;
        margin: 0;
        align-self: safe start;
        justify-self: start;
      }
      @position-try --dsh-portal-stat-viewport {
        position-area: none;
        inset: max(12px, var(--dsh-frame-overlay-top, 12px)) 12px 12px;
        margin: 0;
        align-self: safe start;
        justify-self: safe end;
      }
    `

    /**
     * Use the slot's translator when it injects one, otherwise fall back to the
     * inline English dictionary so a missing `t` seat cannot blank the panel.
     *
     * @param {unknown} t
     * @returns {(key: string) => string}
     */
    function translator(t) {
      if (typeof t === 'function') return /** @type {(key: string) => string} */ (t)
      return (key) => en[key] ?? key
    }

    /**
     * Whether the page is hidden. Polling pauses then, so a background tab
     * does not keep reading the Host for ever.
     *
     * @returns {boolean}
     */
    function panelHidden() {
      return typeof document !== 'undefined' && document.visibilityState === 'hidden'
    }

    /**
     * Whether the panel root is rendered. The Settings section keeps a visited
     * tab mounted while another tab is shown, so the page stays visible while
     * the panel itself is `display: none` and has no client rects. A missing
     * ref or a runtime without `getClientRects` counts as visible, so the first
     * render and a browser-free test still poll.
     *
     * @param {Element | null | undefined} element
     * @returns {boolean}
     */
    function panelRendered(element) {
      if (element === null || element === undefined) return true
      if (typeof element.getClientRects !== 'function') return true
      return element.getClientRects().length > 0
    }

    /**
     * Format a timestamp as a local 24-hour time for the visible status lines.
     *
     * @param {number} timestamp
     * @returns {string}
     */
    function formatTime(timestamp) {
      const date = new Date(timestamp)
      try {
        return date.toLocaleTimeString(undefined, {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
      } catch {
        const hours = String(date.getHours()).padStart(2, '0')
        const minutes = String(date.getMinutes()).padStart(2, '0')
        return `${hours}:${minutes}`
      }
    }

    /**
     * Format a listener target for display, bracketing an IPv6 literal.
     *
     * @param {{ address: string, port: number }} listener
     * @returns {string}
     */
    function formatTarget(listener) {
      const host = listener.address.includes(':') ? `[${listener.address}]` : listener.address
      return `${host}:${listener.port}`
    }

    /**
     * @param {unknown} value
     * @returns {value is Record<string, any>}
     */
    function isPlainObject(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    }

    /**
     * Read a JSON response, treating an unexpected media type or malformed body
     * as unreadable. A response without headers is accepted so the browser-free
     * tests can use a minimal stand-in.
     *
     * @param {unknown} response
     * @returns {Promise<unknown | null>}
     */
    async function readJsonPayload(response) {
      if (!isPlainObject(response)) return null
      try {
        const headers = response.headers
        if (isPlainObject(headers) && typeof headers.get === 'function') {
          const contentType = headers.get('content-type')
          if (typeof contentType === 'string' && contentType.length > 0) {
            const media = contentType.split(';', 1)[0].trim().toLowerCase()
            if (media !== 'application/json') return null
          }
        }
        return await response.json()
      } catch {
        return null
      }
    }

    /**
     * Read the listener configuration route. The result distinguishes an
     * absent route, a failed read and a successful read with an unavailable
     * editor, so each state gets its own copy.
     *
     * @param {AbortController} controller
     * @returns {Promise<
     *   | { kind: 'ok', canEdit: true, listeners: Record<string, unknown>[] }
     *   | { kind: 'ok', canEdit: false, listeners: Record<string, unknown>[], reason: string | null }
     *   | { kind: 'missing' | 'error' }
     * >}
     */
    async function readConfiguration(controller) {
      /** @type {Response} */
      let response
      try {
        response = await fetch(CONFIG_PATH, {
          cache: 'no-store',
          headers: { accept: 'application/json' },
          signal: controller.signal,
        })
      } catch {
        return { kind: 'error' }
      }
      if (controller.signal.aborted) return { kind: 'error' }
      if (response.status === 404) return { kind: 'missing' }
      if (!response.ok) return { kind: 'error' }

      const payload = await readJsonPayload(response)
      if (controller.signal.aborted) return { kind: 'error' }
      if (
        !isPlainObject(payload) ||
        !Array.isArray(payload.listeners) ||
        typeof payload.canEdit !== 'boolean'
      ) {
        return { kind: 'error' }
      }
      if (payload.canEdit) {
        return { kind: 'ok', canEdit: true, listeners: payload.listeners }
      }
      return {
        kind: 'ok',
        canEdit: false,
        listeners: payload.listeners,
        reason: typeof payload.reason === 'string' ? payload.reason : null,
      }
    }

    /**
     * Turn one verified listener into an editable draft row.
     *
     * @param {unknown} listener
     * @param {string} key Stable row key for input ids and React keys.
     * @param {number | null} originalIndex Baseline index, or null for a new row.
     */
    function createDraftRow(listener, key, originalIndex) {
      const source = isPlainObject(listener) ? listener : {}
      const tls = isPlainObject(source.tls) ? source.tls : null
      return {
        key,
        originalIndex,
        address: typeof source.address === 'string' ? source.address : '',
        port: typeof source.port === 'number' ? String(source.port) : '',
        allow: Array.isArray(source.allow)
          ? source.allow.map((rule) => (typeof rule === 'string' ? rule : String(rule)))
          : [],
        tlsEnabled: tls !== null,
        certFile: tls !== null && typeof tls.certFile === 'string' ? tls.certFile : '',
        keyFile: tls !== null && typeof tls.keyFile === 'string' ? tls.keyFile : '',
      }
    }

    /**
     * Build the listener array sent to the Host. A listener with no allowlist
     * rules omits `allow` rather than sending an empty array (E-058), and a
     * disabled TLS toggle omits `tls`.
     *
     * @param {ReturnType<typeof createDraftRow>[]} draft
     * @returns {Record<string, unknown>[]}
     */
    function buildDraftListeners(draft) {
      return draft.map((row) => {
        /** @type {Record<string, unknown>} */
        const listener = { address: row.address, port: Number(row.port) }
        if (row.tlsEnabled) listener.tls = { certFile: row.certFile, keyFile: row.keyFile }
        if (row.allow.length > 0) listener.allow = row.allow.slice()
        return listener
      })
    }

    /**
     * @param {unknown} tls
     * @returns {{ certFile: string, keyFile: string } | undefined}
     */
    function canonicalTls(tls) {
      if (!isPlainObject(tls)) return undefined
      return {
        certFile: typeof tls.certFile === 'string' ? tls.certFile : '',
        keyFile: typeof tls.keyFile === 'string' ? tls.keyFile : '',
      }
    }

    /**
     * A stable representation for comparing a draft with a baseline without
     * depending on property order or resolved IPv6 spelling.
     *
     * @param {unknown} listener
     * @returns {Record<string, unknown>}
     */
    function canonicalListener(listener) {
      const source = isPlainObject(listener) ? listener : {}
      /** @type {Record<string, unknown>} */
      const canonical = {
        address: typeof source.address === 'string' ? source.address : '',
        port: typeof source.port === 'number' && Number.isFinite(source.port) ? source.port : null,
      }
      const tls = canonicalTls(source.tls)
      if (tls !== undefined) canonical.tls = tls
      if (Array.isArray(source.allow)) {
        canonical.allow = source.allow.map((rule) =>
          typeof rule === 'string' ? rule : String(rule),
        )
      }
      return canonical
    }

    /**
     * @param {unknown} left
     * @param {unknown} right
     * @returns {boolean}
     */
    function sameListener(left, right) {
      return JSON.stringify(canonicalListener(left)) === JSON.stringify(canonicalListener(right))
    }

    /**
     * @param {unknown} left
     * @param {unknown} right
     * @returns {boolean}
     */
    function listenersEqual(left, right) {
      if (!Array.isArray(left) || !Array.isArray(right)) return false
      return (
        JSON.stringify(left.map(canonicalListener)) === JSON.stringify(right.map(canonicalListener))
      )
    }

    /**
     * @param {unknown} listener
     * @returns {string}
     */
    function formatEndpoint(listener) {
      const source = isPlainObject(listener) ? listener : {}
      const address = typeof source.address === 'string' ? source.address : ''
      const port =
        typeof source.port === 'number' || typeof source.port === 'string' ? source.port : ''
      const host = address.includes(':') ? `[${address}]` : address
      return `${host}:${port}`
    }

    /** @param {ReturnType<typeof createDraftRow>} row */
    function cardFieldKey(row) {
      return `listener:${row.key}`
    }

    /**
     * @param {ReturnType<typeof createDraftRow>} row
     * @param {string} name
     */
    function rowFieldKey(row, name) {
      return `listener:${row.key}:${name}`
    }

    /**
     * @param {ReturnType<typeof createDraftRow>} row
     * @param {number} index
     */
    function rowAllowFieldKey(row, index) {
      return `listener:${row.key}:allow:${index}`
    }

    /**
     * @param {ReturnType<typeof createDraftRow>} row
     * @param {string} name
     */
    function rowInputId(row, name) {
      return `dsh-portal-${row.key}-${name.replace(/\./g, '-')}`
    }

    /**
     * @param {ReturnType<typeof createDraftRow>} row
     * @param {number} index
     */
    function rowRuleInputId(row, index) {
      return `dsh-portal-${row.key}-allow-${index}`
    }

    /**
     * Validate only the basic shape of the draft. The Host's field errors
     * remain the authority for addresses, ports, rules and TLS files.
     *
     * @param {ReturnType<typeof createDraftRow>[]} draft
     * @param {(key: string) => string} t
     * @returns {Record<string, string>}
     */
    function validateDraft(draft, t) {
      /** @type {Record<string, string>} */
      const fields = {}
      for (const row of draft) {
        if (typeof row.address !== 'string' || row.address.trim().length === 0) {
          fields[rowFieldKey(row, 'address')] = t('fieldAddressRequired')
        }
        const portText = typeof row.port === 'string' ? row.port.trim() : ''
        const portNumber = /^\d+$/.test(portText) ? Number(portText) : Number.NaN
        if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
          fields[rowFieldKey(row, 'port')] = t('fieldPortInvalid')
        }
        if (row.tlsEnabled) {
          if (typeof row.certFile !== 'string' || row.certFile.trim().length === 0) {
            fields[rowFieldKey(row, 'tls.certFile')] = t('fieldCertRequired')
          }
          if (typeof row.keyFile !== 'string' || row.keyFile.trim().length === 0) {
            fields[rowFieldKey(row, 'tls.keyFile')] = t('fieldKeyRequired')
          }
        }
        row.allow.forEach((rule, index) => {
          if (typeof rule !== 'string' || rule.trim().length === 0) {
            fields[rowAllowFieldKey(row, index)] = t('fieldAllowRequired')
          }
        })
      }
      return fields
    }

    /**
     * Describe the destructive parts of a draft: removed listeners, endpoint
     * rebinds and TLS changes on an existing listener. Allowlist-only edits
     * and added listeners are not destructive.
     *
     * @param {Record<string, unknown>[]} baseline
     * @param {ReturnType<typeof createDraftRow>[]} draft
     * @param {(key: string) => string} t
     */
    function describeDestructive(baseline, draft, t) {
      const built = buildDraftListeners(draft)
      /** @type {Set<number>} */
      const kept = new Set()
      /** @type {string[]} */
      const removed = []
      for (const row of draft) {
        if (typeof row.originalIndex === 'number') kept.add(row.originalIndex)
      }
      baseline.forEach((listener, index) => {
        if (!kept.has(index)) removed.push(formatEndpoint(listener))
      })
      /** @type {string[]} */
      const rebound = []
      /** @type {string[]} */
      const tlsChanged = []
      draft.forEach((row, index) => {
        if (row.originalIndex === null || row.originalIndex === undefined) return
        const original = baseline[row.originalIndex]
        if (original === undefined) return
        const next = built[index]
        if (next.address !== original.address || next.port !== original.port) {
          rebound.push(
            `${formatEndpoint(original)} ${t('destructiveReboundTarget')} ${formatEndpoint(next)}`,
          )
        }
        const originalTls = canonicalTls(isPlainObject(original) ? original.tls : undefined)
        const nextTls = row.tlsEnabled
          ? { certFile: row.certFile, keyFile: row.keyFile }
          : undefined
        if (JSON.stringify(originalTls) !== JSON.stringify(nextTls)) {
          tlsChanged.push(formatEndpoint(original))
        }
      })
      return {
        removed,
        rebound,
        tlsChanged,
        destructive: removed.length > 0 || rebound.length > 0 || tlsChanged.length > 0,
      }
    }

    /**
     * Map field-keyed Host errors back to the draft rows and inputs that
     * produced them. Unknown keys are returned separately for the alert.
     *
     * @param {unknown} rawFields
     * @param {ReturnType<typeof createDraftRow>[]} draft
     * @returns {{ fields: Record<string, string>, extra: string[] }}
     */
    function mapServerFields(rawFields, draft) {
      /** @type {Record<string, string>} */
      const fields = {}
      /** @type {string[]} */
      const extra = []
      if (!isPlainObject(rawFields)) return { fields, extra }
      for (const [field, message] of Object.entries(rawFields)) {
        if (typeof message !== 'string' || message.length === 0) continue
        const match = /^listeners\[(\d+)\](.*)$/.exec(field)
        if (match !== null) {
          const row = draft[Number(match[1])]
          if (row === undefined) {
            extra.push(message)
            continue
          }
          const suffix = match[2]
          if (suffix === '') fields[cardFieldKey(row)] = message
          else if (suffix === '.address') fields[rowFieldKey(row, 'address')] = message
          else if (suffix === '.port') fields[rowFieldKey(row, 'port')] = message
          else if (suffix === '.allow') fields[rowFieldKey(row, 'allow')] = message
          else if (suffix === '.tls') fields[rowFieldKey(row, 'tls')] = message
          else if (suffix === '.tls.certFile') fields[rowFieldKey(row, 'tls.certFile')] = message
          else if (suffix === '.tls.keyFile') fields[rowFieldKey(row, 'tls.keyFile')] = message
          else {
            const rule = /^\.allow\[(\d+)\]$/.exec(suffix)
            if (rule === null) extra.push(message)
            else fields[rowAllowFieldKey(row, Number(rule[1]))] = message
          }
          continue
        }
        if (field === 'listeners') fields.list = message
        else extra.push(message)
      }
      return { fields, extra }
    }

    /**
     * The error fields in the form's reading order, for moving focus to the
     * first problem after a rejection.
     *
     * @param {ReturnType<typeof createDraftRow>[]} draft
     * @returns {string[]}
     */
    function focusOrderFor(draft) {
      /** @type {string[]} */
      const keys = ['list']
      for (const row of draft) {
        keys.push(cardFieldKey(row), rowFieldKey(row, 'address'), rowFieldKey(row, 'port'))
        keys.push(rowFieldKey(row, 'allow'))
        for (let index = 0; index < row.allow.length; index += 1) {
          keys.push(rowAllowFieldKey(row, index))
        }
        keys.push(
          rowFieldKey(row, 'tls'),
          rowFieldKey(row, 'tls.certFile'),
          rowFieldKey(row, 'tls.keyFile'),
        )
      }
      return keys
    }

    /**
     * Read the live state for a saved listener from the shared snapshot.
     *
     * @param {PortalView} view
     * @param {Record<string, unknown>} listener
     * @returns {Record<string, unknown> | null}
     */
    function liveListenerFor(view, listener) {
      if (!Array.isArray(view.listeners)) return null
      for (const live of view.listeners) {
        if (
          isPlainObject(live) &&
          live.address === listener.address &&
          live.port === listener.port
        ) {
          return live
        }
      }
      return null
    }

    /**
     * Create the shared status store: one snapshot, one in-flight read and one
     * five-second interval for every mounted consumer. The store starts on the
     * first subscriber, skips ticks while the document is hidden or no
     * subscriber root is rendered, and clears its timer and aborts a hung read
     * when the last subscriber unsubscribes.
     */
    function createStatusStore() {
      /** @type {Set<{ notify: (view: PortalView) => void, rendered: () => boolean }>} */
      const subscribers = new Set()
      /** @type {PortalView} */
      let view = {
        status: 'loading',
        listeners: [],
        updatedAt: null,
        stale: false,
        pending: false,
        restarting: false,
        reason: null,
      }
      /** @type {{ listeners: Record<string, unknown>[], updatedAt: number } | null} */
      let snapshot = null
      /** @type {AbortController | null} */
      let active = null
      /** @type {ReturnType<typeof setTimeout> | null} */
      let readTimeout = null
      /** @type {ReturnType<typeof setInterval> | null} */
      let timer = null

      /**
       * Publish a new snapshot to every subscriber.
       *
       * @param {PortalView} next
       */
      function publish(next) {
        view = next
        for (const subscriber of subscribers) subscriber.notify(view)
      }

      /**
       * Keep the last good snapshot and report a transient read failure
       * without pretending the last reading is current. A save-triggered
       * restarting state survives until a read succeeds again.
       *
       * @param {'missing' | 'error'} kind
       */
      function applyFailure(kind) {
        if (snapshot !== null) {
          publish({
            status: 'ready',
            listeners: snapshot.listeners,
            updatedAt: snapshot.updatedAt,
            stale: true,
            pending: false,
            restarting: view.restarting,
            reason: kind,
          })
          return
        }
        publish({
          status: kind === 'missing' ? 'unavailable' : 'error',
          listeners: [],
          updatedAt: null,
          stale: false,
          pending: false,
          restarting: view.restarting,
          reason: kind,
        })
      }

      /**
       * Read the status route once and classify the result. A 404 is reported
       * as missing so the no-snapshot copy can name the absent route.
       *
       * @param {AbortController} controller
       * @returns {Promise<{ kind: 'ok', listeners: Record<string, unknown>[] } | { kind: 'missing' | 'error' }>}
       */
      async function readStatus(controller) {
        /** @type {Response} */
        let response
        try {
          response = await fetch(STATUS_PATH, {
            cache: 'no-store',
            headers: { accept: 'application/json' },
            signal: controller.signal,
          })
        } catch {
          return { kind: 'error' }
        }
        if (controller.signal.aborted) return { kind: 'error' }
        if (response.status === 404) return { kind: 'missing' }
        if (!response.ok) return { kind: 'error' }

        /** @type {unknown} */
        let payload
        try {
          payload = await response.json()
        } catch {
          return { kind: 'error' }
        }
        if (controller.signal.aborted) return { kind: 'error' }
        if (
          payload === null ||
          typeof payload !== 'object' ||
          !Array.isArray(/** @type {{ listeners?: unknown }} */ (payload).listeners)
        ) {
          return { kind: 'error' }
        }
        return {
          kind: 'ok',
          listeners: /** @type {{ listeners: Record<string, unknown>[] }} */ (payload).listeners,
        }
      }

      /** Fetch one snapshot and fold the outcome into the shared view. */
      async function load() {
        if (active !== null) return
        const controller = new AbortController()
        active = controller
        const timeout = setTimeout(() => {
          controller.abort()
        }, READ_TIMEOUT_MS)
        readTimeout = timeout
        publish({ ...view, pending: true })

        /** @type {{ kind: 'ok', listeners: Record<string, unknown>[] } | { kind: 'missing' | 'error' }} */
        let outcome
        try {
          outcome = await readStatus(controller)
        } catch {
          outcome = { kind: 'error' }
        } finally {
          if (readTimeout === timeout) readTimeout = null
          clearTimeout(timeout)
        }

        if (active !== controller) return
        active = null
        if (outcome.kind === 'ok') {
          const updatedAt = Date.now()
          snapshot = { listeners: outcome.listeners, updatedAt }
          publish({
            status: 'ready',
            listeners: outcome.listeners,
            updatedAt,
            stale: false,
            pending: false,
            restarting: false,
            reason: null,
          })
          return
        }
        applyFailure(outcome.kind)
      }

      /** Start the shared poller and read once immediately. */
      function start() {
        if (timer === null) {
          timer = setInterval(() => {
            if (panelHidden()) return
            let rendered = false
            for (const subscriber of subscribers) {
              if (subscriber.rendered()) {
                rendered = true
                break
              }
            }
            if (!rendered) return
            void load()
          }, POLL_INTERVAL_MS)
        }
        void load()
      }

      /** Stop polling, clear the read timeout and abort a read when the last subscriber leaves. */
      function stop() {
        if (timer !== null) {
          clearInterval(timer)
          timer = null
        }
        if (readTimeout !== null) {
          clearTimeout(readTimeout)
          readTimeout = null
        }
        if (active !== null) {
          const controller = active
          active = null
          controller.abort()
        }
        if (view.pending) view = { ...view, pending: false }
      }

      /**
       * Subscribe one consumer to the shared store.
       *
       * @param {(view: PortalView) => void} notify
       * @param {() => boolean} rendered
       * @returns {() => void}
       */
      function subscribe(notify, rendered) {
        const subscriber = { notify, rendered }
        subscribers.add(subscriber)
        notify(view)
        if (subscribers.size === 1) start()
        return () => {
          if (!subscribers.delete(subscriber)) return
          if (subscribers.size === 0) stop()
        }
      }

      /** Read the current status immediately unless a read is already running. */
      function refresh() {
        if (subscribers.size === 0) return
        void load()
      }

      /** Enter the local save-triggered restarting state until a read succeeds again. */
      function markRestarting() {
        if (readTimeout !== null) {
          clearTimeout(readTimeout)
          readTimeout = null
        }
        if (active !== null) {
          const controller = active
          active = null
          controller.abort()
        }
        publish({ ...view, pending: false, restarting: true })
      }

      return {
        view: () => view,
        subscribe,
        refresh,
        markRestarting,
      }
    }

    /** The single status store shared by the settings page and the composer indicator. */
    const statusStore = createStatusStore()

    /**
     * Subscribe a component to the shared store. The store uses the subscriber's
     * root to decide whether any consumer is rendered before a tick reads.
     *
     * @param {{ current: Element | null | undefined }} rootRef
     * @returns {PortalView}
     */
    function useStatusStore(rootRef) {
      const [view, setView] = React.useState(() => statusStore.view())
      React.useEffect(
        () =>
          statusStore.subscribe(setView, () =>
            panelRendered(/** @type {Element | null | undefined} */ (rootRef.current)),
          ),
        [],
      )
      return view
    }

    /**
     * Render the last error of one listener as history, never as current state.
     * A listening listener that retains an error is shown as recovered, with
     * the secondary label colour instead of the red error treatment.
     *
     * @param {{ t: (key: string) => string, lastError: unknown, recovered: boolean, currentFailure: boolean }} props
     */
    function LastError({ t, lastError, recovered, currentFailure }) {
      if (lastError === null || typeof lastError !== 'object') {
        return React.createElement('p', { className: 'dsh-portal-no-error' }, t('noError'))
      }

      const error = /** @type {{ code?: unknown, message?: unknown }} */ (lastError)
      const code = typeof error.code === 'string' ? error.code : null
      const message = typeof error.message === 'string' ? error.message : ''

      return React.createElement(
        'div',
        { className: 'dsh-portal-error' },
        code === null
          ? null
          : React.createElement(
              'code',
              {
                className: 'dsh-portal-error-code',
                'data-tone': currentFailure ? 'error' : 'recovered',
              },
              code,
            ),
        React.createElement('p', { className: 'dsh-portal-error-message' }, message),
        React.createElement(
          'p',
          { className: 'dsh-portal-hint' },
          t(recovered ? 'recoveredHint' : 'lastErrorHint'),
        ),
      )
    }

    /**
     * Render the configured allowlist, or the allow-all wording when absent.
     *
     * @param {{ t: (key: string) => string, allow: unknown }} props
     */
    function AllowRules({ t, allow }) {
      if (!Array.isArray(allow)) {
        return React.createElement(
          'span',
          { className: 'dsh-portal-all-addresses' },
          t('allAddresses'),
        )
      }

      return React.createElement(
        'ul',
        { className: 'dsh-portal-rules' },
        allow.map((rule, index) =>
          React.createElement(
            'li',
            { key: `${index}:${String(rule)}`, className: 'dsh-portal-rule' },
            String(rule),
          ),
        ),
      )
    }

    /**
     * Render one listener: target, state badge, last error and allowlist.
     *
     * @param {{ t: (key: string) => string, listener: Record<string, unknown> }} props
     */
    function ListenerRow({ t, listener }) {
      const state = typeof listener.state === 'string' ? listener.state : 'unknown'
      const stateKey = STATE_KEYS[state] ?? 'stateUnknown'
      const lastError = listener.lastError === undefined ? null : listener.lastError
      const hasError = lastError !== null && typeof lastError === 'object'
      const recovered = state === 'listening' && hasError
      const currentFailure = state === 'retrying' || state === 'failed'
      const target = {
        address: typeof listener.address === 'string' ? listener.address : '',
        port: typeof listener.port === 'number' ? listener.port : 0,
      }

      return React.createElement(
        'li',
        { className: 'dsh-portal-listener' },
        React.createElement(
          'div',
          { className: 'dsh-portal-listener-header' },
          React.createElement('span', { className: 'dsh-portal-target' }, formatTarget(target)),
          React.createElement(
            'span',
            { className: 'dsh-portal-badge', 'data-state': state },
            React.createElement('span', {
              className: 'dsh-portal-dot',
              'data-state': state,
              'aria-hidden': true,
            }),
            t(stateKey),
          ),
        ),
        React.createElement(
          'dl',
          { className: 'dsh-portal-details' },
          React.createElement(
            'dt',
            { className: 'dsh-portal-label' },
            t(recovered ? 'recoveredLabel' : 'lastErrorLabel'),
          ),
          React.createElement(
            'dd',
            { className: 'dsh-portal-value' },
            React.createElement(LastError, {
              t,
              lastError,
              recovered,
              currentFailure,
            }),
          ),
          React.createElement('dt', { className: 'dsh-portal-label' }, t('allowedLabel')),
          React.createElement(
            'dd',
            { className: 'dsh-portal-value' },
            React.createElement(AllowRules, { t, allow: listener.allow }),
          ),
        ),
      )
    }

    /** A fresh state for the closed edit mode. */
    function createIdleEditorState() {
      return {
        phase: 'idle',
        reason: null,
        baseline: [],
        draft: [],
        saving: false,
        reloading: false,
        confirming: false,
        error: null,
        focusTick: 0,
        restarting: false,
        recovered: false,
        restartTimedOut: false,
        recoveryConfigOk: false,
      }
    }

    /**
     * Render one labelled text input with its hint and error, keeping the
     * error wired through aria-describedby.
     *
     * @param {{
     *   elementKey?: string,
     *   id: string,
     *   label: string,
     *   value: string,
     *   onChange: (event: { target: { value: string } }) => void,
     *   error?: string,
     *   disabled: boolean,
     *   inputMode?: string,
     *   hint?: string,
     *   inputRef?: { current: unknown },
     *   wide?: boolean,
     * }} options
     */
    function renderTextField(options) {
      const errorId = `${options.id}-error`
      /** @type {Record<string, unknown>} */
      const inputProps = {
        id: options.id,
        type: 'text',
        className: 'dsh-portal-input',
        value: options.value,
        onChange: options.onChange,
        disabled: options.disabled,
        autoComplete: 'off',
        spellCheck: false,
        'aria-invalid': options.error === undefined ? undefined : 'true',
        'aria-describedby': options.error === undefined ? undefined : errorId,
      }
      if (options.inputMode !== undefined) inputProps.inputMode = options.inputMode
      if (options.inputRef !== undefined) inputProps.ref = options.inputRef
      return React.createElement(
        'div',
        {
          key: options.elementKey,
          className: options.wide ? 'dsh-portal-field dsh-portal-field-wide' : 'dsh-portal-field',
        },
        React.createElement(
          'label',
          { htmlFor: options.id, className: 'dsh-portal-field-label' },
          options.label,
        ),
        React.createElement('input', inputProps),
        options.hint === undefined
          ? null
          : React.createElement('p', { className: 'dsh-portal-field-hint' }, options.hint),
        options.error === undefined
          ? null
          : React.createElement(
              'p',
              { id: errorId, className: 'dsh-portal-field-error' },
              options.error,
            ),
      )
    }

    /**
     * Render the alert that summarises a save or validation failure.
     *
     * @param {{ error: Record<string, any> | null, alertRef: { current: unknown } }} options
     */
    function renderErrorAlert(options) {
      const { error, alertRef } = options
      if (error === null || error === undefined) return null
      return React.createElement(
        'div',
        {
          ref: alertRef,
          className: 'dsh-portal-form-alert',
          role: 'alert',
          tabIndex: -1,
        },
        React.createElement(
          'p',
          { className: 'dsh-portal-form-alert-text' },
          String(error.summary),
        ),
        error.nextStep === null || error.nextStep === undefined
          ? null
          : React.createElement(
              'p',
              { className: 'dsh-portal-form-alert-next' },
              String(error.nextStep),
            ),
      )
    }

    /**
     * The Portal listeners page: the live read-only view plus an explicit edit
     * mode with a listener form. The form tracks the loaded baseline and the
     * draft, confirms destructive changes, maps Host field errors back to the
     * affected inputs and reports restart recovery through the shared status
     * store.
     *
     * @param {{ t?: unknown }} [props]
     */
    function PortalPanel(props) {
      const t = translator(props?.t)
      const rootRef = React.useRef(null)
      const view = useStatusStore(rootRef)
      const pending = view.pending
      const [edit, setEdit] = React.useState(createIdleEditorState)
      const rowIdRef = React.useRef(0)
      const fieldRefs = React.useRef({})
      const alertRef = React.useRef(null)
      const mountedRef = React.useRef(true)
      const configRequestRef = React.useRef(0)
      const configAbortRef = React.useRef(null)
      const configTimeoutRef = React.useRef(null)
      const saveAbortRef = React.useRef(null)
      const saveTimeoutRef = React.useRef(null)
      const savingRef = React.useRef(false)
      const restartRef = React.useRef(false)
      const savedListenersRef = React.useRef([])
      const recoveryConfigOkRef = React.useRef(false)
      const recoveryTimerRef = React.useRef(null)
      const recoveryDeadlineRef = React.useRef(null)
      const recoveryAbortRef = React.useRef(null)
      const recoveryTimeoutRef = React.useRef(null)

      /**
       * A persistent ref object for one focusable field.
       *
       * @param {string} key
       * @returns {{ current: any }}
       */
      function fieldRef(key) {
        const refs = fieldRefs.current
        if (!(key in refs)) refs[key] = { current: null }
        return refs[key]
      }

      /**
       * @param {Record<string, unknown>[]} listeners
       * @returns {ReturnType<typeof createDraftRow>[]}
       */
      function makeRows(listeners) {
        return listeners.map((listener, index) =>
          createDraftRow(listener, `l${rowIdRef.current++}`, index),
        )
      }

      /** Clear every restart recovery timer and abort an in-flight re-read. */
      function clearRecoveryTimers() {
        if (recoveryTimerRef.current !== null) {
          clearTimeout(recoveryTimerRef.current)
          recoveryTimerRef.current = null
        }
        if (recoveryDeadlineRef.current !== null) {
          clearTimeout(recoveryDeadlineRef.current)
          recoveryDeadlineRef.current = null
        }
        if (recoveryAbortRef.current !== null) {
          const controller = recoveryAbortRef.current
          recoveryAbortRef.current = null
          controller.abort()
        }
        if (recoveryTimeoutRef.current !== null) {
          clearTimeout(recoveryTimeoutRef.current)
          recoveryTimeoutRef.current = null
        }
      }

      /** Stop the recovery loop without changing the rendered state. */
      function stopRecovery() {
        restartRef.current = false
        clearRecoveryTimers()
      }

      /** Schedule the next restart recovery tick. */
      function scheduleRecoveryTick() {
        if (!mountedRef.current || !restartRef.current) return
        if (recoveryTimerRef.current !== null) clearTimeout(recoveryTimerRef.current)
        recoveryTimerRef.current = setTimeout(() => {
          recoveryTimerRef.current = null
          void runRecoveryTick()
        }, RESTART_POLL_MS)
      }

      /** Refresh status and configuration while the Portal restarts. */
      async function runRecoveryTick() {
        if (!mountedRef.current || !restartRef.current) return
        statusStore.refresh()
        if (!recoveryConfigOkRef.current) {
          const controller = new AbortController()
          recoveryAbortRef.current = controller
          const timeout = setTimeout(() => controller.abort(), READ_TIMEOUT_MS)
          recoveryTimeoutRef.current = timeout
          /** @type {Awaited<ReturnType<typeof readConfiguration>>} */
          let outcome
          try {
            outcome = await readConfiguration(controller)
          } catch {
            outcome = { kind: 'error' }
          } finally {
            clearTimeout(timeout)
            if (recoveryTimeoutRef.current === timeout) recoveryTimeoutRef.current = null
            if (recoveryAbortRef.current === controller) recoveryAbortRef.current = null
          }
          if (!mountedRef.current || !restartRef.current) return
          if (outcome.kind === 'ok' && outcome.canEdit) {
            if (listenersEqual(outcome.listeners, savedListenersRef.current)) {
              recoveryConfigOkRef.current = true
              setEdit((previous) => ({ ...previous, recoveryConfigOk: true }))
            } else {
              stopRecovery()
              recoveryConfigOkRef.current = false
              setEdit((previous) => ({
                ...previous,
                restarting: false,
                recoveryConfigOk: false,
                error: {
                  fields: {},
                  summary: t('restartConflict'),
                  nextStep: null,
                  code: null,
                  kind: 'restart',
                },
                focusTick: previous.focusTick + 1,
              }))
              return
            }
          }
        }
        if (!mountedRef.current || !restartRef.current) return
        scheduleRecoveryTick()
      }

      /**
       * Enter the restarting state after a confirmed save and start waiting
       * for the listeners to report again.
       *
       * @param {Record<string, unknown>[]} savedListeners
       * @param {ReturnType<typeof createDraftRow>[]} rows
       */
      function enterRestart(savedListeners, rows) {
        savedListenersRef.current = savedListeners
        restartRef.current = true
        recoveryConfigOkRef.current = false
        clearRecoveryTimers()
        statusStore.markRestarting()
        setEdit((previous) => ({
          ...previous,
          baseline: savedListeners,
          draft: rows,
          saving: false,
          confirming: false,
          error: null,
          restarting: true,
          recovered: false,
          restartTimedOut: false,
          recoveryConfigOk: false,
        }))
        scheduleRecoveryTick()
        recoveryDeadlineRef.current = setTimeout(() => {
          recoveryDeadlineRef.current = null
          if (!mountedRef.current || !restartRef.current) return
          restartRef.current = false
          recoveryConfigOkRef.current = false
          clearRecoveryTimers()
          setEdit((previous) => ({
            ...previous,
            restarting: false,
            restartTimedOut: true,
            recoveryConfigOk: false,
          }))
        }, RESTART_TIMEOUT_MS)
      }

      /** Finish recovery once the configuration matches and status reports again. */
      function finishRecovery() {
        if (!restartRef.current) return
        stopRecovery()
        recoveryConfigOkRef.current = false
        setEdit((previous) => ({
          ...previous,
          restarting: false,
          recovered: true,
          restartTimedOut: false,
          recoveryConfigOk: false,
        }))
      }

      /**
       * Load the configuration route.
       *
       * @param {'enter' | 'reload'} mode
       */
      function loadConfiguration(mode) {
        abortConfigRequest()
        const requestId = ++configRequestRef.current
        const controller = new AbortController()
        configAbortRef.current = controller
        const timeout = setTimeout(() => controller.abort(), READ_TIMEOUT_MS)
        configTimeoutRef.current = timeout
        if (mode === 'enter') {
          setEdit({ ...createIdleEditorState(), phase: 'loading' })
        } else {
          setEdit((previous) => ({
            ...previous,
            reloading: true,
            error: null,
            confirming: false,
            restarting: false,
            recovered: false,
            restartTimedOut: false,
            recoveryConfigOk: false,
          }))
        }
        void (async () => {
          /** @type {Awaited<ReturnType<typeof readConfiguration>>} */
          let outcome
          try {
            outcome = await readConfiguration(controller)
          } catch {
            outcome = { kind: 'error' }
          } finally {
            clearTimeout(timeout)
            if (configTimeoutRef.current === timeout) configTimeoutRef.current = null
            if (configAbortRef.current === controller) configAbortRef.current = null
          }
          if (!mountedRef.current || requestId !== configRequestRef.current) return
          if (outcome.kind === 'ok') {
            if (!outcome.canEdit) {
              setEdit({
                ...createIdleEditorState(),
                phase: 'unavailable',
                reason: outcome.reason,
              })
              return
            }
            const rows = makeRows(outcome.listeners)
            setEdit((previous) => ({
              ...(mode === 'enter' ? createIdleEditorState() : previous),
              phase: 'ready',
              reason: null,
              baseline: outcome.listeners,
              draft: rows,
              reloading: false,
              confirming: false,
              error: null,
              restarting: false,
              recovered: false,
              restartTimedOut: false,
              recoveryConfigOk: false,
            }))
            return
          }
          if (outcome.kind === 'missing') {
            setEdit({ ...createIdleEditorState(), phase: 'missing' })
            return
          }
          if (mode === 'reload') {
            setEdit((previous) => ({
              ...previous,
              reloading: false,
              error: {
                fields: {},
                summary: t('reloadError'),
                nextStep: t('reloadErrorNext'),
                code: null,
                kind: 'reload',
              },
              focusTick: previous.focusTick + 1,
            }))
            return
          }
          setEdit({ ...createIdleEditorState(), phase: 'failed' })
        })()
      }

      /** Enter edit mode and load the configuration. */
      function enterEditMode() {
        if (savingRef.current) return
        stopRecovery()
        recoveryConfigOkRef.current = false
        loadConfiguration('enter')
      }

      /** Refresh configuration and status on an explicit Reload. */
      function reloadConfiguration() {
        if (savingRef.current) return
        stopRecovery()
        recoveryConfigOkRef.current = false
        statusStore.refresh()
        loadConfiguration('reload')
      }

      /** Retry a failed or unavailable configuration read. */
      function retryConfiguration() {
        if (savingRef.current) return
        stopRecovery()
        recoveryConfigOkRef.current = false
        statusStore.refresh()
        loadConfiguration('enter')
      }

      /** Leave edit mode and discard the draft and any recovery loop. */
      function closeEditor() {
        if (savingRef.current) return
        configRequestRef.current += 1
        abortConfigRequest()
        stopRecovery()
        recoveryConfigOkRef.current = false
        setEdit((previous) => ({ ...createIdleEditorState(), focusTick: previous.focusTick }))
      }

      /**
       * Apply a draft change. Any edit clears the previous error and closes an
       * open destructive confirmation so it never describes stale content.
       *
       * @param {(previous: ReturnType<typeof createDraftRow>[]) => ReturnType<typeof createDraftRow>[]} mutator
       */
      function updateDraft(mutator) {
        if (savingRef.current) return
        setEdit((previous) => ({
          ...previous,
          draft: mutator(previous.draft),
          confirming: false,
          error: null,
        }))
      }

      /**
       * @param {number} index
       * @param {Partial<ReturnType<typeof createDraftRow>>} patch
       */
      function updateListener(index, patch) {
        updateDraft((previous) =>
          previous.map((row, position) => (position === index ? { ...row, ...patch } : row)),
        )
      }

      /** Add a blank listener row. */
      function addListener() {
        const row = createDraftRow(null, `l${rowIdRef.current++}`, null)
        updateDraft((previous) => [...previous, row])
      }

      /** @param {number} index */
      function removeListener(index) {
        updateDraft((previous) => previous.filter((_, position) => position !== index))
      }

      /** @param {number} index */
      function addRule(index) {
        updateDraft((previous) =>
          previous.map((row, position) =>
            position === index ? { ...row, allow: [...row.allow, ''] } : row,
          ),
        )
      }

      /**
       * @param {number} index
       * @param {number} ruleIndex
       * @param {string} value
       */
      function updateRule(index, ruleIndex, value) {
        updateDraft((previous) =>
          previous.map((row, position) =>
            position === index
              ? {
                  ...row,
                  allow: row.allow.map((rule, current) => (current === ruleIndex ? value : rule)),
                }
              : row,
          ),
        )
      }

      /**
       * @param {number} index
       * @param {number} ruleIndex
       */
      function removeRule(index, ruleIndex) {
        updateDraft((previous) =>
          previous.map((row, position) =>
            position === index
              ? { ...row, allow: row.allow.filter((_, current) => current !== ruleIndex) }
              : row,
          ),
        )
      }

      /**
       * @param {{ fields: Record<string, string>, summary: string, nextStep: string | null, code: string | null, kind: string }} error
       */
      function showError(error) {
        setEdit((previous) => ({
          ...previous,
          saving: false,
          confirming: false,
          error,
          focusTick: previous.focusTick + 1,
        }))
      }

      /**
       * @param {Record<string, unknown>} error
       * @param {ReturnType<typeof createDraftRow>[]} draft
       */
      function handleServerError(error, draft) {
        savingRef.current = false
        const mapped = mapServerFields(error.fields, draft)
        let summary = t('saveFailed')
        let nextStep = t('saveFailedNext')
        const code = typeof error.code === 'string' ? error.code : null
        if (code === 'invalid-config') {
          const message = typeof error.message === 'string' ? error.message : ''
          summary = message.length > 0 ? message : t('saveRejected')
          nextStep = t('fixErrorsNext')
        } else if (code === 'overridden') {
          summary = t('overrideError')
          nextStep = t('overrideNext')
        } else if (code === 'conflict') {
          summary = t('conflictError')
          nextStep = t('conflictNext')
        } else if (code === 'activation-failed') {
          summary = t('activationError')
          nextStep = t('activationNext')
        } else if (code === 'unavailable') {
          summary = t('saveUnavailable')
          nextStep = t('saveUnavailableNext')
        }
        if (mapped.extra.length > 0) summary = `${summary} ${mapped.extra.join(' ')}`
        showError({
          fields: mapped.fields,
          summary,
          nextStep,
          code,
          kind: 'server',
        })
      }

      /**
       * A POST with no readable response is ambiguous. Re-read the
       * configuration before claiming failure; if the saved listeners are
       * already present, the save succeeded (E-055).
       *
       * @param {Record<string, unknown>[]} built
       */
      async function confirmLostResponse(built) {
        const controller = new AbortController()
        saveAbortRef.current = controller
        const timeout = setTimeout(() => controller.abort(), READ_TIMEOUT_MS)
        saveTimeoutRef.current = timeout
        /** @type {Awaited<ReturnType<typeof readConfiguration>>} */
        let outcome
        try {
          outcome = await readConfiguration(controller)
        } catch {
          outcome = { kind: 'error' }
        } finally {
          clearTimeout(timeout)
          if (saveTimeoutRef.current === timeout) saveTimeoutRef.current = null
          if (saveAbortRef.current === controller) saveAbortRef.current = null
        }
        if (!mountedRef.current) {
          savingRef.current = false
          return
        }
        if (outcome.kind === 'ok' && outcome.canEdit && listenersEqual(outcome.listeners, built)) {
          const rows = makeRows(outcome.listeners)
          savingRef.current = false
          enterRestart(outcome.listeners, rows)
          return
        }
        savingRef.current = false
        showError({
          fields: {},
          summary: t('unconfirmedError'),
          nextStep: t('unconfirmedNext'),
          code: null,
          kind: 'unconfirmed',
        })
      }

      /**
       * Send one save request. The caller has already validated the shape.
       *
       * @param {ReturnType<typeof createDraftRow>[]} draft
       * @param {Record<string, unknown>[]} baseline
       * @param {Record<string, unknown>[]} built
       */
      async function performSave(draft, baseline, built) {
        if (savingRef.current) return
        savingRef.current = true
        setEdit((previous) => ({ ...previous, saving: true, confirming: false, error: null }))
        const controller = new AbortController()
        saveAbortRef.current = controller
        const timeout = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS)
        saveTimeoutRef.current = timeout
        /** @type {Response | null} */
        let response = null
        let failed = false
        try {
          response = await fetch(CONFIG_PATH, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ listeners: built, base: baseline }),
            signal: controller.signal,
          })
        } catch {
          failed = true
        }
        clearTimeout(timeout)
        if (saveTimeoutRef.current === timeout) saveTimeoutRef.current = null
        if (saveAbortRef.current === controller) saveAbortRef.current = null
        if (!mountedRef.current) {
          savingRef.current = false
          return
        }
        if (failed || !isPlainObject(response)) {
          await confirmLostResponse(built)
          return
        }
        if (response.ok === true) {
          const payload = await readJsonPayload(response)
          if (!mountedRef.current) {
            savingRef.current = false
            return
          }
          if (
            isPlainObject(payload) &&
            payload.saved === true &&
            Array.isArray(payload.listeners)
          ) {
            const rows = makeRows(payload.listeners)
            savingRef.current = false
            enterRestart(payload.listeners, rows)
            return
          }
          await confirmLostResponse(built)
          return
        }
        const payload = await readJsonPayload(response)
        if (!mountedRef.current) {
          savingRef.current = false
          return
        }
        if (
          isPlainObject(payload) &&
          isPlainObject(payload.error) &&
          typeof payload.error.code === 'string' &&
          typeof payload.error.message === 'string'
        ) {
          handleServerError(payload.error, draft)
          return
        }
        await confirmLostResponse(built)
      }

      /**
       * Handle a Save click. Validation runs first; a destructive draft opens
       * the inline confirmation instead of sending the request.
       *
       * @param {boolean} skipConfirmation
       */
      function submitSave(skipConfirmation) {
        if (savingRef.current) return
        const draft = edit.draft
        const baseline = edit.baseline
        const built = buildDraftListeners(draft)
        const fields = validateDraft(draft, t)
        if (Object.keys(fields).length > 0) {
          setEdit((previous) => ({
            ...previous,
            confirming: false,
            error: {
              fields,
              summary: t('clientErrorsSummary'),
              nextStep: null,
              code: null,
              kind: 'client',
            },
            focusTick: previous.focusTick + 1,
          }))
          return
        }
        if (!skipConfirmation) {
          const destructive = describeDestructive(baseline, draft, t)
          if (destructive.destructive) {
            setEdit((previous) => ({ ...previous, confirming: true, error: null }))
            return
          }
        }
        void performSave(draft, baseline, built)
      }

      // Finish restart recovery once configuration has come back and the shared
      // status reading reports again. A status read that started before a save
      // was aborted by markRestarting, so it cannot clear the restart early.
      React.useEffect(() => {
        if (!edit.restarting || !edit.recoveryConfigOk) return
        if (view.status === 'ready' && !view.restarting) finishRecovery()
      }, [edit.restarting, edit.recoveryConfigOk, view])

      // Move focus to the first field with an error, or to the alert when no
      // field maps.
      React.useEffect(() => {
        if (edit.focusTick === 0) return
        const error = edit.error
        if (error === null || error === undefined) return
        for (const key of focusOrderFor(edit.draft)) {
          if (error.fields[key] === undefined) continue
          const ref = fieldRefs.current[key]
          const target = ref === undefined ? null : ref.current
          if (target !== null && target !== undefined && typeof target.focus === 'function') {
            target.focus()
            return
          }
        }
        const alert = alertRef.current
        if (alert !== null && alert !== undefined && typeof alert.focus === 'function') {
          alert.focus()
        }
      }, [edit.focusTick])

      // Clearing every timer and aborting a read on unmount leaves nothing
      // running behind a closed Settings tab.
      React.useEffect(
        () => () => {
          mountedRef.current = false
          configRequestRef.current += 1
          abortConfigRequest()
          if (saveAbortRef.current !== null) {
            const controller = saveAbortRef.current
            saveAbortRef.current = null
            controller.abort()
          }
          if (saveTimeoutRef.current !== null) {
            clearTimeout(saveTimeoutRef.current)
            saveTimeoutRef.current = null
          }
          savingRef.current = false
          stopRecovery()
        },
        [],
      )

      /** Abort any configuration read and clear its timeout. */
      function abortConfigRequest() {
        if (configAbortRef.current !== null) {
          const controller = configAbortRef.current
          configAbortRef.current = null
          controller.abort()
        }
        if (configTimeoutRef.current !== null) {
          clearTimeout(configTimeoutRef.current)
          configTimeoutRef.current = null
        }
      }

      /** Read the current status immediately unless a read is already running. */
      function refresh() {
        statusStore.refresh()
      }

      /** Render the edit mode, its loading and unavailable states, and the form. */
      function renderEditor() {
        if (edit.phase === 'idle') return null
        /** @type {unknown[]} */
        const children = []
        children.push(
          React.createElement(
            'div',
            { key: 'editor-header', className: 'dsh-portal-editor-header' },
            React.createElement('h3', { className: 'dsh-portal-editor-title' }, t('editorTitle')),
            edit.phase === 'ready'
              ? null
              : React.createElement(
                  'div',
                  { className: 'dsh-portal-editor-actions' },
                  edit.phase === 'loading'
                    ? null
                    : React.createElement(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-portal-button',
                          onClick: retryConfiguration,
                          disabled: edit.saving,
                        },
                        t('reload'),
                      ),
                  React.createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-portal-button',
                      onClick: closeEditor,
                      disabled: edit.saving,
                    },
                    t('close'),
                  ),
                ),
          ),
        )
        if (edit.phase === 'loading') {
          children.push(
            React.createElement(
              'p',
              { key: 'loading', className: 'dsh-portal-editor-message', role: 'status' },
              t('editorLoading'),
            ),
          )
        } else if (edit.phase === 'missing') {
          children.push(
            React.createElement(
              'p',
              { key: 'missing', className: 'dsh-portal-editor-message' },
              t('editorMissing'),
            ),
          )
        } else if (edit.phase === 'failed') {
          children.push(
            React.createElement(
              'p',
              { key: 'failed', className: 'dsh-portal-editor-message' },
              t('editorFailed'),
            ),
          )
        } else if (edit.phase === 'unavailable') {
          let message = t('editorUnavailableUnknown')
          if (edit.reason === 'missing-editor') message = t('editorUnavailableEditor')
          else if (edit.reason === 'missing-entry') message = t('editorUnavailableEntry')
          children.push(
            React.createElement(
              'p',
              { key: 'unavailable', className: 'dsh-portal-editor-message' },
              message,
            ),
          )
        } else if (edit.phase === 'ready') {
          const baseline = edit.baseline
          const draft = edit.draft
          const built = buildDraftListeners(draft)
          const dirty = !listenersEqual(built, baseline)
          const fields = edit.error === null ? {} : edit.error.fields
          const destructive = describeDestructive(baseline, draft, t)
          if (edit.error !== null) {
            children.push(
              React.createElement(
                'div',
                { key: 'alert-wrap' },
                renderErrorAlert({ error: edit.error, alertRef }),
              ),
            )
          }
          if (edit.restarting) {
            children.push(
              React.createElement(
                'p',
                {
                  key: 'restarting',
                  className: 'dsh-portal-editor-notice',
                  role: 'status',
                },
                t('restartingNotice'),
              ),
            )
          } else if (edit.recovered) {
            children.push(
              React.createElement(
                'p',
                {
                  key: 'recovered',
                  className: 'dsh-portal-editor-notice',
                  role: 'status',
                },
                t('restartRecovered'),
              ),
            )
          } else if (edit.restartTimedOut) {
            children.push(
              React.createElement(
                'p',
                {
                  key: 'timed-out',
                  className: 'dsh-portal-editor-notice',
                  role: 'status',
                },
                t('restartTimeout'),
              ),
            )
          }
          children.push(
            React.createElement(
              'p',
              { key: 'restart-note', className: 'dsh-portal-editor-notice' },
              t('restartNote'),
            ),
          )
          if (dirty) {
            children.push(
              React.createElement(
                'p',
                { key: 'unsaved', className: 'dsh-portal-editor-notice' },
                t('unsaved'),
              ),
            )
          }

          const listError = fields.list
          const listChildren = []
          if (draft.length === 0) {
            listChildren.push(
              React.createElement(
                'p',
                { key: 'empty', className: 'dsh-portal-editor-empty' },
                t('editorEmpty'),
              ),
            )
          }
          draft.forEach((row, index) => {
            const fieldsetKey = cardFieldKey(row)
            const cardError = fields[fieldsetKey]
            const cardErrorId = `dsh-portal-${row.key}-error`
            const addressError = fields[rowFieldKey(row, 'address')]
            const portError = fields[rowFieldKey(row, 'port')]
            const allowError = fields[rowFieldKey(row, 'allow')]
            const tlsError = fields[rowFieldKey(row, 'tls')]
            const certError = fields[rowFieldKey(row, 'tls.certFile')]
            const keyError = fields[rowFieldKey(row, 'tls.keyFile')]
            const addressId = rowInputId(row, 'address')
            const portId = rowInputId(row, 'port')
            const tlsId = rowInputId(row, 'tls')
            const certId = rowInputId(row, 'tls.certFile')
            const keyId = rowInputId(row, 'tls.keyFile')
            const allowLabelId = `dsh-portal-${row.key}-allow-label`
            const allowErrorId = `dsh-portal-${row.key}-allow-error`
            const unchanged =
              row.originalIndex !== null &&
              row.originalIndex !== undefined &&
              baseline[row.originalIndex] !== undefined &&
              sameListener(built[index], baseline[row.originalIndex])
            const live = unchanged ? liveListenerFor(view, built[index]) : null
            let badgeState = 'pending'
            let badgeLabel = t('pendingState')
            if (unchanged) {
              const liveState =
                live !== null && typeof live.state === 'string' ? live.state : 'unknown'
              badgeState = liveState
              badgeLabel = t(STATE_KEYS[liveState] ?? 'stateUnknown')
            }
            const cardChildren = [
              React.createElement(
                'legend',
                { key: 'legend', className: 'dsh-portal-listener-legend' },
                `${t('listenerHeading')} ${index + 1}`,
              ),
            ]
            if (cardError !== undefined) {
              cardChildren.push(
                React.createElement(
                  'p',
                  { key: 'card-error', id: cardErrorId, className: 'dsh-portal-field-error' },
                  cardError,
                ),
              )
            }
            cardChildren.push(
              React.createElement(
                'div',
                { key: 'status', className: 'dsh-portal-listener-status' },
                React.createElement(
                  'span',
                  { className: 'dsh-portal-badge', 'data-state': badgeState },
                  React.createElement('span', {
                    className: 'dsh-portal-dot',
                    'data-state': badgeState,
                    'aria-hidden': true,
                  }),
                  badgeLabel,
                ),
                React.createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-portal-button',
                    onClick: () => removeListener(index),
                    disabled: edit.saving,
                    'aria-label': `${t('removeListener')} ${index + 1}`,
                  },
                  t('removeListener'),
                ),
              ),
            )
            cardChildren.push(
              React.createElement(
                'div',
                { key: 'endpoint-row', className: 'dsh-portal-field-row' },
                renderTextField({
                  elementKey: 'address',
                  id: addressId,
                  label: t('fieldAddress'),
                  value: row.address,
                  onChange: (event) => updateListener(index, { address: event.target.value }),
                  error: addressError,
                  disabled: edit.saving,
                  hint: t('fieldAddressHint'),
                  inputRef: fieldRef(rowFieldKey(row, 'address')),
                  wide: true,
                }),
                renderTextField({
                  elementKey: 'port',
                  id: portId,
                  label: t('fieldPort'),
                  value: row.port,
                  onChange: (event) => updateListener(index, { port: event.target.value }),
                  error: portError,
                  disabled: edit.saving,
                  inputMode: 'numeric',
                  inputRef: fieldRef(rowFieldKey(row, 'port')),
                }),
              ),
            )

            const allowChildren = [
              React.createElement(
                'span',
                { key: 'allow-label', id: allowLabelId, className: 'dsh-portal-field-label' },
                t('allowedLabel'),
              ),
              React.createElement(
                'p',
                { key: 'allow-hint', className: 'dsh-portal-field-hint' },
                t('allowHint'),
              ),
            ]
            if (row.allow.length === 0) {
              allowChildren.push(
                React.createElement(
                  'p',
                  { key: 'all', className: 'dsh-portal-field-hint' },
                  t('allAddresses'),
                ),
              )
            } else {
              row.allow.forEach((rule, ruleIndex) => {
                const ruleId = rowRuleInputId(row, ruleIndex)
                const ruleError = fields[rowAllowFieldKey(row, ruleIndex)]
                allowChildren.push(
                  React.createElement(
                    'div',
                    { key: `rule-${row.key}-${ruleIndex}`, className: 'dsh-portal-allow-rule' },
                    renderTextField({
                      elementKey: 'rule-field',
                      id: ruleId,
                      label: `${t('ruleLabel')} ${ruleIndex + 1}`,
                      value: rule,
                      onChange: (event) => updateRule(index, ruleIndex, event.target.value),
                      error: ruleError,
                      disabled: edit.saving,
                      inputRef: fieldRef(rowAllowFieldKey(row, ruleIndex)),
                    }),
                    React.createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-portal-button',
                        onClick: () => removeRule(index, ruleIndex),
                        disabled: edit.saving,
                        'aria-label': `${t('removeRule')} ${ruleIndex + 1}`,
                      },
                      t('removeRule'),
                    ),
                  ),
                )
              })
            }
            allowChildren.push(
              React.createElement(
                'div',
                { key: 'allow-actions', className: 'dsh-portal-editor-actions' },
                React.createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-portal-button',
                    onClick: () => addRule(index),
                    disabled: edit.saving,
                  },
                  t('addRule'),
                ),
              ),
            )
            if (allowError !== undefined) {
              allowChildren.push(
                React.createElement(
                  'p',
                  {
                    key: 'allow-error',
                    id: allowErrorId,
                    className: 'dsh-portal-field-error',
                  },
                  allowError,
                ),
              )
            }
            cardChildren.push(
              React.createElement(
                'div',
                {
                  key: 'allow',
                  ref: fieldRef(rowFieldKey(row, 'allow')),
                  className: 'dsh-portal-allowlist',
                  role: 'group',
                  tabIndex: -1,
                  'aria-labelledby': allowLabelId,
                  'aria-invalid': allowError === undefined ? undefined : 'true',
                  'aria-describedby': allowError === undefined ? undefined : allowErrorId,
                },
                allowChildren,
              ),
            )

            const tlsErrorId = `${tlsId}-error`
            cardChildren.push(
              React.createElement(
                'div',
                { key: 'tls', className: 'dsh-portal-field' },
                React.createElement(
                  'div',
                  { className: 'dsh-portal-checkbox-row' },
                  React.createElement('input', {
                    id: tlsId,
                    ref: fieldRef(rowFieldKey(row, 'tls')),
                    type: 'checkbox',
                    className: 'dsh-portal-checkbox',
                    checked: row.tlsEnabled,
                    onChange: (event) =>
                      updateListener(index, { tlsEnabled: event.target.checked }),
                    disabled: edit.saving,
                    'aria-invalid': tlsError === undefined ? undefined : 'true',
                    'aria-describedby': tlsError === undefined ? undefined : tlsErrorId,
                  }),
                  React.createElement(
                    'label',
                    { htmlFor: tlsId, className: 'dsh-portal-checkbox-label' },
                    t('tlsToggle'),
                  ),
                ),
                React.createElement('p', { className: 'dsh-portal-field-hint' }, t('tlsHint')),
                tlsError === undefined
                  ? null
                  : React.createElement(
                      'p',
                      { id: tlsErrorId, className: 'dsh-portal-field-error' },
                      tlsError,
                    ),
              ),
            )
            if (row.tlsEnabled) {
              cardChildren.push(
                React.createElement(
                  'div',
                  { key: 'tls-files', className: 'dsh-portal-field-row' },
                  renderTextField({
                    elementKey: 'cert',
                    id: certId,
                    label: t('tlsCertificate'),
                    value: row.certFile,
                    onChange: (event) => updateListener(index, { certFile: event.target.value }),
                    error: certError,
                    disabled: edit.saving,
                    inputRef: fieldRef(rowFieldKey(row, 'tls.certFile')),
                    wide: true,
                  }),
                  renderTextField({
                    elementKey: 'key',
                    id: keyId,
                    label: t('tlsKey'),
                    value: row.keyFile,
                    onChange: (event) => updateListener(index, { keyFile: event.target.value }),
                    error: keyError,
                    disabled: edit.saving,
                    inputRef: fieldRef(rowFieldKey(row, 'tls.keyFile')),
                    wide: true,
                  }),
                ),
              )
            }

            listChildren.push(
              React.createElement(
                'fieldset',
                {
                  key: row.key,
                  ref: fieldRef(fieldsetKey),
                  className: 'dsh-portal-listener-fieldset',
                  tabIndex: -1,
                  'aria-invalid': cardError === undefined ? undefined : 'true',
                  'aria-describedby': cardError === undefined ? undefined : cardErrorId,
                },
                cardChildren,
              ),
            )
          })
          children.push(
            React.createElement(
              'div',
              {
                key: 'list',
                ref: fieldRef('list'),
                className: 'dsh-portal-editor-list',
                role: 'group',
                tabIndex: -1,
                'aria-label': t('editorTitle'),
                'aria-invalid': listError === undefined ? undefined : 'true',
                'aria-describedby':
                  listError === undefined ? undefined : 'dsh-portal-listeners-error',
              },
              listChildren,
              listError === undefined
                ? null
                : React.createElement(
                    'p',
                    {
                      key: 'list-error',
                      id: 'dsh-portal-listeners-error',
                      className: 'dsh-portal-field-error',
                    },
                    listError,
                  ),
            ),
          )

          if (edit.confirming) {
            /** @type {unknown[]} */
            const confirmChildren = [
              React.createElement(
                'h4',
                {
                  key: 'confirm-title',
                  id: 'dsh-portal-confirm-title',
                  className: 'dsh-portal-confirm-title',
                },
                t('confirmHeading'),
              ),
            ]
            if (destructive.removed.length > 0) {
              confirmChildren.push(
                React.createElement(
                  'p',
                  { key: 'removed', className: 'dsh-portal-confirm-line' },
                  `${t('destructiveRemoved')}${destructive.removed.join(', ')}`,
                ),
              )
            }
            if (destructive.rebound.length > 0) {
              confirmChildren.push(
                React.createElement(
                  'p',
                  { key: 'rebound', className: 'dsh-portal-confirm-line' },
                  `${t('destructiveRebound')}${destructive.rebound.join(', ')}`,
                ),
              )
            }
            if (destructive.tlsChanged.length > 0) {
              confirmChildren.push(
                React.createElement(
                  'p',
                  { key: 'tls-changed', className: 'dsh-portal-confirm-line' },
                  `${t('destructiveTls')}${destructive.tlsChanged.join(', ')}`,
                ),
              )
            }
            confirmChildren.push(
              React.createElement(
                'p',
                { key: 'impact', className: 'dsh-portal-confirm-line' },
                t('restartImpact'),
              ),
              React.createElement(
                'div',
                { key: 'confirm-actions', className: 'dsh-portal-editor-actions' },
                React.createElement(
                  'button',
                  {
                    key: 'confirm-save',
                    type: 'button',
                    className: 'dsh-portal-button',
                    onClick: () => submitSave(true),
                    disabled: edit.saving,
                  },
                  t('confirmSave'),
                ),
                React.createElement(
                  'button',
                  {
                    key: 'confirm-cancel',
                    type: 'button',
                    className: 'dsh-portal-button',
                    onClick: () => setEdit((previous) => ({ ...previous, confirming: false })),
                    disabled: edit.saving,
                  },
                  t('cancel'),
                ),
              ),
            )
            children.push(
              React.createElement(
                'div',
                {
                  key: 'confirm',
                  className: 'dsh-portal-confirm',
                  role: 'group',
                  'aria-labelledby': 'dsh-portal-confirm-title',
                },
                confirmChildren,
              ),
            )
          } else {
            children.push(
              React.createElement(
                'div',
                { key: 'actions', className: 'dsh-portal-editor-actions' },
                React.createElement(
                  'button',
                  {
                    key: 'add',
                    type: 'button',
                    className: 'dsh-portal-button',
                    onClick: addListener,
                    disabled: edit.saving,
                  },
                  t('addListener'),
                ),
                React.createElement(
                  'button',
                  {
                    key: 'reload',
                    type: 'button',
                    className: 'dsh-portal-button',
                    onClick: reloadConfiguration,
                    disabled: edit.saving || edit.reloading,
                  },
                  t(edit.reloading ? 'reloading' : 'reload'),
                ),
                React.createElement(
                  'button',
                  {
                    key: 'save',
                    type: 'button',
                    className: 'dsh-portal-button',
                    onClick: () => submitSave(false),
                    disabled: !dirty || edit.saving || edit.reloading,
                  },
                  t(edit.saving ? 'saving' : 'save'),
                ),
                React.createElement(
                  'button',
                  {
                    key: 'cancel',
                    type: 'button',
                    className: 'dsh-portal-button',
                    onClick: closeEditor,
                    disabled: edit.saving,
                  },
                  t('cancel'),
                ),
              ),
            )
          }
        }
        return React.createElement(
          'section',
          {
            key: 'editor',
            className: 'dsh-portal-editor',
            'aria-label': t('editorTitle'),
          },
          children,
        )
      }

      let liveMessage = ''
      if (view.status === 'loading') {
        liveMessage = t('loading')
      } else if (view.status === 'unavailable') {
        liveMessage = t('unavailable')
      } else if (view.status === 'error') {
        liveMessage = t('error')
      }

      /** @type {unknown[]} */
      const body = []
      if (view.status === 'loading') {
        body.push(
          React.createElement(
            'p',
            { key: 'loading', className: 'dsh-portal-message' },
            t('loading'),
          ),
        )
      } else if (view.status === 'unavailable') {
        body.push(
          React.createElement(
            'p',
            { key: 'unavailable', className: 'dsh-portal-message' },
            t('unavailable'),
          ),
        )
      } else if (view.status === 'error') {
        body.push(
          React.createElement(
            'p',
            { key: 'error', className: 'dsh-portal-message dsh-portal-message-error' },
            t('error'),
          ),
        )
      } else {
        if (view.updatedAt !== null) {
          body.push(
            React.createElement(
              'p',
              { key: 'updated', className: 'dsh-portal-updated' },
              `${t('updated')} ${formatTime(view.updatedAt)}`,
            ),
          )
        }
        if (view.stale && view.updatedAt !== null) {
          body.push(
            React.createElement(
              'p',
              { key: 'stale', className: 'dsh-portal-stale' },
              `${t('stale')} ${t('lastGood')} ${formatTime(view.updatedAt)}.`,
            ),
          )
        }
        if (view.listeners.length === 0) {
          body.push(
            React.createElement('p', { key: 'empty', className: 'dsh-portal-message' }, t('empty')),
          )
        } else {
          body.push(
            React.createElement(
              'ul',
              { key: 'list', className: 'dsh-portal-list' },
              view.listeners.map((listener, index) =>
                React.createElement(ListenerRow, {
                  key: `${String(listener.address)}:${String(listener.port)}:${index}`,
                  t,
                  listener,
                }),
              ),
            ),
          )
        }
      }

      const actions = [
        React.createElement(
          'button',
          {
            key: 'refresh',
            type: 'button',
            className: 'dsh-portal-refresh',
            onClick: refresh,
            disabled: pending,
            'aria-busy': pending ? 'true' : 'false',
          },
          t(pending ? 'refreshing' : 'refresh'),
        ),
      ]
      if (edit.phase === 'idle') {
        actions.push(
          React.createElement(
            'button',
            {
              key: 'edit',
              type: 'button',
              className: 'dsh-portal-button',
              onClick: enterEditMode,
            },
            t('editListeners'),
          ),
        )
      }

      return React.createElement(
        'section',
        {
          ref: rootRef,
          className: 'dsh-portal-panel',
          'aria-busy': pending || edit.saving ? 'true' : 'false',
        },
        React.createElement('style', null, STYLE),
        React.createElement(
          'div',
          { className: 'dsh-portal-header' },
          React.createElement('h2', { className: 'dsh-portal-title' }, t('title')),
          React.createElement('div', { className: 'dsh-portal-header-actions' }, actions),
        ),
        React.createElement('p', { className: 'dsh-portal-intro' }, t('intro')),
        React.createElement(
          'aside',
          { className: 'dsh-portal-help' },
          React.createElement('h3', { className: 'dsh-portal-help-title' }, t('helpTitle')),
          React.createElement('p', { className: 'dsh-portal-help-text' }, t('helpMachine')),
          React.createElement('p', { className: 'dsh-portal-help-text' }, t('helpAddress')),
          React.createElement('p', { className: 'dsh-portal-help-text' }, t('helpAccess')),
        ),
        React.createElement('p', { className: 'dsh-portal-live', role: 'status' }, liveMessage),
        renderEditor(),
        body,
        React.createElement('p', { className: 'dsh-portal-footer' }, t('footer')),
      )
    }

    /**
     * @typedef {object} PortalIndicatorView
     * @property {'loading' | 'active' | 'partly-active' | 'unavailable' | 'not-configured' | 'status-unavailable' | 'restarting'} state
     * @property {'neutral' | 'success' | 'warn' | 'error'} tone
     * @property {string} label
     */

    /**
     * Collapse an unknown or malformed listener state to `unknown`.
     *
     * @param {unknown} listener
     * @returns {string}
     */
    function listenerState(listener) {
      if (listener === null || typeof listener !== 'object') return 'unknown'
      const state = /** @type {{ state?: unknown }} */ (listener).state
      return typeof state === 'string' ? state : 'unknown'
    }

    /**
     * Derive the indicator's state, colour tone and label from the shared view.
     *
     * @param {PortalView} view
     * @param {(key: string) => string} t
     * @returns {PortalIndicatorView}
     */
    function describeIndicator(view, t) {
      if (view.restarting) {
        return {
          state: 'restarting',
          tone: 'warn',
          label: t('indicatorRestarting'),
        }
      }
      if (view.status === 'loading') {
        return {
          state: 'loading',
          tone: 'neutral',
          label: t('indicatorLoading'),
        }
      }
      if (view.status === 'ready') {
        if (view.listeners.length === 0) {
          return {
            state: 'not-configured',
            tone: 'neutral',
            label: t('indicatorNotConfigured'),
          }
        }
        const states = view.listeners.map(listenerState)
        const listening = states.filter((state) => state === 'listening').length
        const failing = states.filter((state) => state === 'retrying' || state === 'failed').length
        if (listening === 0) {
          return {
            state: 'unavailable',
            tone: 'error',
            label: t('indicatorUnavailable'),
          }
        }
        if (failing > 0) {
          return {
            state: 'partly-active',
            tone: 'warn',
            label: t('indicatorPartlyActive'),
          }
        }
        return {
          state: 'active',
          tone: 'success',
          label: t('indicatorActive'),
        }
      }
      return {
        state: 'status-unavailable',
        tone: 'error',
        label: t('indicatorStatusUnavailable'),
      }
    }

    /**
     * Describe the listener details shown while the popup is open. Only
     * a successful, non-restarting reading counts as current; a last-good
     * snapshot stays visible with its stale wording, while loading, failures
     * before a first reading and a restart have no listener details yet.
     *
     * @param {PortalView} view
     * @returns {{ kind: 'unavailable' } | { kind: 'ready', listeners: Record<string, unknown>[], stale: boolean, updatedAt: number | null }}
     */
    function describeIndicatorDetails(view) {
      if (view.restarting || view.status !== 'ready') return { kind: 'unavailable' }
      return {
        kind: 'ready',
        listeners: view.listeners,
        stale: view.stale,
        updatedAt: view.updatedAt,
      }
    }

    /**
     * Render the popup's listener details below its heading.
     *
     * @param {ReturnType<typeof describeIndicatorDetails>} details
     * @param {(key: string) => string} t
     * @returns {unknown[]}
     */
    function renderIndicatorDetails(details, t) {
      if (details.kind === 'unavailable') {
        return [
          React.createElement(
            'p',
            { key: 'unavailable', className: 'dsh-portal-indicator-message' },
            t('indicatorDetailsUnavailable'),
          ),
        ]
      }

      const count = details.listeners.length
      /** @type {unknown[]} */
      const children = []
      if (details.stale && details.updatedAt !== null) {
        children.push(
          React.createElement(
            'p',
            { key: 'stale', className: 'dsh-portal-indicator-stale' },
            `${t('stale')} ${t('lastGood')} ${formatTime(details.updatedAt)}.`,
          ),
        )
      }
      if (count === 0) {
        children.push(
          React.createElement(
            'p',
            { key: 'empty', className: 'dsh-portal-indicator-message' },
            t('indicatorNotConfiguredDetail'),
          ),
        )
      } else {
        children.push(
          React.createElement(
            'ul',
            { key: 'list', className: 'dsh-portal-indicator-list' },
            details.listeners.map((listener, index) => {
              const state = listenerState(listener)
              const source = isPlainObject(listener) ? listener : {}
              const target = {
                address: typeof source.address === 'string' ? source.address : '',
                port: typeof source.port === 'number' ? source.port : 0,
              }
              return React.createElement(
                'li',
                {
                  key: `${target.address}:${target.port}:${index}`,
                  className: 'dsh-portal-indicator-listener',
                },
                React.createElement(
                  'span',
                  { className: 'dsh-portal-indicator-target' },
                  formatTarget(target),
                ),
                React.createElement(
                  'span',
                  { className: 'dsh-portal-indicator-listener-state' },
                  t(STATE_KEYS[state] ?? 'stateUnknown'),
                ),
              )
            }),
          ),
        )
      }
      return children
    }

    /**
     * Whether an event target sits inside a rendered element.
     *
     * @param {unknown} container
     * @param {unknown} target
     * @returns {boolean}
     */
    function containsTarget(container, target) {
      if (container === null || container === undefined) return false
      if (target === null || target === undefined) return false
      if (typeof Node !== 'undefined' && !(target instanceof Node)) return false
      const element = /** @type {{ contains?: unknown }} */ (container)
      if (typeof element.contains !== 'function') return false
      return /** @type {(node: unknown) => boolean} */ (element.contains)(target)
    }

    /** Give each mounted indicator its own dialog id and anchor name. */
    let nextIndicatorId = 0

    /**
     * The compact presence indicator below the composer. Its toggle reads only
     * the shared store: no documented client API opens Settings, so it neither
     * links there nor reads the Settings DOM. Its root is checked for rendering
     * so a hidden session does not keep polling. Opening it is local state
     * only, so it makes no request and changes no configuration. The listener
     * popup mounts in the application document through `createPortal` from the
     * shared `react-dom` module and anchors above its trigger with CSS, so it
     * does not depend on the newer optional `useDocumentPortal` prop.
     *
     * @param {{ t?: unknown }} [props]
     */
    function PortalIndicator(props) {
      const t = translator(props?.t)
      const rootRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const idsRef = React.useRef(null)
      if (idsRef.current === null) {
        idsRef.current = {
          dialogId: `dsh-portal-indicator-dialog-${nextIndicatorId}`,
          anchorName: `--dsh-portal-indicator-anchor-${nextIndicatorId}`,
        }
        nextIndicatorId += 1
      }
      const { dialogId, anchorName } = idsRef.current
      const [open, setOpen] = React.useState(false)
      const view = useStatusStore(rootRef)
      const indicator = describeIndicator(view, t)
      const details = describeIndicatorDetails(view)

      function toggle() {
        setOpen((value) => !value)
      }

      /**
       * Toggle from Enter or Space and suppress the button's native click. A
       * repeat is still prevented, because Chromium emits a click for every
       * auto-repeated Enter keydown, but it does not toggle again.
       *
       * @param {{ key?: unknown, repeat?: unknown, preventDefault?: () => void }} event
       */
      function onKeyDown(event) {
        if (event.key !== 'Enter' && event.key !== ' ') return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (event.repeat === true) return
        toggle()
      }

      /**
       * Close the popup on Escape or a pointer press or click outside it. The
       * trigger and the portaled panel count as inside; an outside click is
       * never cancelled, so it still activates the control it lands on.
       */
      React.useEffect(() => {
        if (!open) return undefined
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
          return undefined
        }

        /** @param {unknown} target */
        function isOutside(target) {
          return (
            !containsTarget(rootRef.current, target) && !containsTarget(panelRef.current, target)
          )
        }

        /** @param {{ key?: unknown }} event */
        function onKeyDown(event) {
          if (event.key === 'Escape') setOpen(false)
        }

        /** @param {{ target?: unknown }} event */
        function onPointerDown(event) {
          if (isOutside(event.target)) setOpen(false)
        }

        /** @param {{ target?: unknown }} event */
        function onClick(event) {
          if (isOutside(event.target)) setOpen(false)
        }

        document.addEventListener('keydown', onKeyDown)
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('click', onClick, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('click', onClick, true)
        }
      }, [open])

      /** @type {unknown[]} */
      const children = [
        React.createElement('style', { key: 'style' }, INDICATOR_STYLE),
        React.createElement(
          'button',
          {
            key: 'toggle',
            type: 'button',
            className: 'dsh-portal-indicator-toggle',
            'aria-label': indicator.label,
            'aria-haspopup': 'dialog',
            'aria-expanded': open ? 'true' : 'false',
            'aria-controls': dialogId,
            onClick: toggle,
            onKeyDown,
          },
          React.createElement('span', {
            className: 'dsh-portal-indicator-dot',
            'data-state': indicator.state,
            'data-tone': indicator.tone,
            'aria-hidden': true,
          }),
          React.createElement('span', { className: 'dsh-portal-indicator-label' }, indicator.label),
        ),
      ]

      const root = React.createElement(
        'div',
        {
          ref: rootRef,
          className: 'dsh-portal-indicator',
          role: 'status',
          'data-state': indicator.state,
          'aria-label': indicator.label,
          style: { anchorName },
        },
        children,
      )

      let dialog = null
      if (open) {
        const count =
          details.kind === 'ready'
            ? `${details.listeners.length} ${t(
                details.listeners.length === 1
                  ? 'indicatorListenerSingular'
                  : 'indicatorListenerPlural',
              )}`
            : null
        dialog = createPortal(
          React.createElement(
            'div',
            {
              ref: panelRef,
              id: dialogId,
              className: 'dsh-portal-indicator-dialog',
              role: 'dialog',
              'aria-label': t('indicatorDetailsLabel'),
              style: { positionAnchor: anchorName },
            },
            React.createElement(
              'div',
              { key: 'heading', className: 'dsh-portal-indicator-heading' },
              React.createElement(
                'h2',
                { key: 'title', className: 'dsh-portal-indicator-title' },
                t('indicatorDetailsLabel'),
              ),
              count === null
                ? null
                : React.createElement(
                    'span',
                    { key: 'count', className: 'dsh-portal-indicator-count' },
                    count,
                  ),
            ),
            React.createElement('div', {
              key: 'rule',
              className: 'dsh-portal-indicator-rule',
              'aria-hidden': true,
            }),
            renderIndicatorDetails(details, t),
          ),
          document.body,
        )
      }

      return React.createElement(React.Fragment, null, root, dialog)
    }

    /**
     * Register the settings page, which shows the read-only listener view and
     * its Edit mode, and the composer presence indicator. Both consumers read
     * the Host route through the shared
     * store with an ordinary same-origin fetch; there is no push channel. The
     * section owner's `close` and standard props are ignored, so the panel
     * renders with no props. The indicator is optional: a Host without the
     * composer dock slot simply never invokes its injection callback.
     *
     * @param {object} ctx Cordis client context.
     */
    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { en }), 'dsh-portal: locale')

      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: 'portal',
            order: 30,
            label: () => t('tab'),
          },
          PortalPanel,
        ),
      )

      ctx.slots.inject('conversation.composer.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.composer.dock',
            id: 'portal',
            order: 2,
          },
          PortalIndicator,
        ),
      )
    }

    return { inject: ['slots', 'locale'], apply, statusStore }
  },
})

// ErrorBoundary.tsx — the panel must never go blank, and must never STAY broken.
//
// Without a boundary a single throw in render unmounts the whole React tree and
// leaves an empty window, which is exactly the symptom reported during live
// trading. This catches the throw, shows a banner Jim can read, and pushes the
// error plus component stack to the main-process log so the cause is still
// there after the fact.
//
// TVCM-60 adds the half that was missing. On 2026-12-02 one bad card tripped
// this boundary at 13:07:24 and the next 43 healthy analyses could not clear
// it, because the error state was only ever cleared by Jim pressing something.
// For fifteen minutes the panel looked like it had lost its connection while
// everything behind it ran perfectly (TVCM-59). A boundary that cannot recover
// on its own turns a one-card glitch into an outage, so `resetKeys` now clears
// it the moment a new analysis arrives.

import React from 'react';
import { resetKeysChanged } from '../shared/card-format.mjs';

type Props = {
  /** Shown on the banner so Jim knows which part failed. */
  section?: string;
  /**
   * Clear the error when any of these change — in the panel, the analysis id, so a new
   * analysis heals a stale section by itself (TVCM-60). Without it the section stays
   * broken until someone presses a button.
   */
  resetKeys?: ReadonlyArray<unknown>;
  children: React.ReactNode;
};

type State = { error: Error | null; stack: string | null; at: string | null };

/** Clock time for the card — local, seconds precision, no date noise. */
function nowLabel(): string {
  return new Date().toLocaleTimeString('en-US', { hour12: false });
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, stack: null, at: null };

  /** React calls this on a render throw; swapping in the error card. */
  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, at: nowLabel() };
  }

  /** Record the component stack and get it into the always-on log file. */
  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const section = this.props.section ?? 'panel';
    const stack   = info.componentStack ?? '';
    this.setState({ stack });
    // console.error is forwarded to the main log, so one call covers both. The reset keys
    // go in too: in the panel they are the analysis id, which is what identifies the exact
    // card in trades.db when this is read back afterwards.
    const keys = (this.props.resetKeys ?? []).map(String).join(',');
    console.error(
      `[TVCM-UI-RENDER] ${section} render threw: ${error.name}: ${error.message}` +
      (keys ? ` (card ${keys})` : '') + `\n` +
      `${error.stack ?? ''}\ncomponent stack:${stack}`
    );
  }

  /**
   * Clear a tripped boundary when new data arrives, so the panel heals itself.
   * This is the TVCM-59 fix: a transient fault must not become a permanent one.
   */
  componentDidUpdate(prev: Props): void {
    if (this.state.error && resetKeysChanged(prev.resetKeys, this.props.resetKeys)) {
      this.setState({ error: null, stack: null, at: null });
    }
  }

  /** Drop the error and re-render the section; a reload is the last resort. */
  private retry = (): void => {
    this.setState({ error: null, stack: null, at: null });
  };

  /** Full renderer reload, for when re-rendering throws straight back. */
  private reload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    const { error, at } = this.state;
    if (!error) return this.props.children;
    const section = this.props.section ?? 'panel';
    // A compact banner, not a full card: the section it replaces is one part of the panel
    // and will clear itself on the next analysis, so it should not look like a disaster
    // or take the space of the thing it is standing in for (TVCM-60).
    return (
      <div className="ui-error-banner" role="alert">
        <span className="ui-error-code">TVCM-UI-CARD-ERROR</span>
        <span className="ui-error-time">{at}</span>
        <span className="ui-error-what">
          The {section} could not be drawn — it will clear itself on the next analysis.
        </span>
        <span className="ui-error-msg" title={`${error.name}: ${error.message}`}>
          {error.name}: {error.message}
        </span>
        <button className="ui-error-btn" onClick={this.retry}>Try again</button>
        <button className="ui-error-btn" onClick={this.reload}>Reload panel</button>
      </div>
    );
  }
}

export default ErrorBoundary;

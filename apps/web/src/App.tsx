import { HashRouter, Route, Routes } from "react-router";
import { Component, useEffect, type ReactNode } from "react";
import { Notice } from "./components/Sheet.js";
import { applyTheme, loadTheme } from "./lib/storage.js";
import { EmbedRoute } from "./routes/Embed.js";
import { Home } from "./routes/Home.js";
import { NewTournament } from "./routes/New.js";
import { NotFound } from "./routes/NotFound.js";
import { TournamentRoute } from "./routes/Tournament.js";

/**
 * Routing rides in the hash for two reasons: GitHub Pages has no SPA rewrite, and
 * the tournament's own data already travels in the hash's query string, so a
 * shared link is `#/t/:id?d=<log>` and needs no server to resolve it.
 */
export function App() {
  useEffect(() => {
    applyTheme(loadTheme());
  }, []);

  return (
    <Recover>
      <HashRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/new" element={<NewTournament />} />
          <Route path="/t/:id/*" element={<TournamentRoute />} />
          <Route path="/embed/:id" element={<EmbedRoute />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </HashRouter>
    </Recover>
  );
}

/** A page that fails to draw says so and leaves a way out, instead of going blank. */
class Recover extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  private readonly retry = () => this.setState({ failed: false });

  override componentDidMount() {
    window.addEventListener("hashchange", this.retry);
  }

  override componentWillUnmount() {
    window.removeEventListener("hashchange", this.retry);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="mx-auto max-w-3xl px-5 py-16">
        <Notice tone="warn">
          This page could not be drawn. What you have saved is still on this device.{" "}
          <a href="#/" className="underline underline-offset-2">
            Back to your tournaments
          </a>
        </Notice>
      </div>
    );
  }
}

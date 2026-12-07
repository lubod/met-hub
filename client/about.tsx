import React from "react";
import { observer } from "mobx-react";
import { CredentialResponse } from "@react-oauth/google";
import pkg from "../package.json";
import { AppContext } from ".";
import Myhr from "./misc/myhr";
import { Container } from "./misc/container";
import AuthCtrl from "./auth/authCtrl";
import Heading from "./misc/heading";
import { t } from "./i18n/i18n";

export async function handleGoogleLogin(response: CredentialResponse, authCtrl: AuthCtrl) {
  console.debug("google login", response);
  try {
    const res = await fetch("/api/googleLogin", {
      method: "POST",
      body: JSON.stringify({
        token: response.credential,
      }),
      headers: {
        "Content-Type": "application/json",
      },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      throw new Error(
        errBody?.msg || t("about.loginError", { status: res.status }),
      );
    }
    const data = await res.json();
    authCtrl.setAuth(
      data.given_name,
      data.family_name,
      data.expiresAt,
      data.id,
      data.createdAt,
      null,
      data.email,
    );
    // Pick up the authoritative isAdmin flag and station list from the server.
    await authCtrl.fetchProfile();
  } catch (e) {
    console.error("google login failed:", e);
    alert(
      e instanceof Error && e.message
        ? t("about.signInFailed", { msg: e.message })
        : t("about.signInFailedRetry"),
    );
  }
}

type Props = {
  appContext: AppContext;
  className?: string;
};

const About = observer(({ appContext, className }: Props) => {
  console.debug("About render");

  return (
    <Container className={className ?? "max-w-sm mx-auto"}>
      <div className="pt-7 pb-6">
        <Heading>www.met-hub.com</Heading>
      </div>
      <Myhr />
      <div className="flex flex-col gap-4">
        <p className="text-white/70 text-sm leading-relaxed">
          {t("about.description1")}{" "}
          <a
            className="underline text-cyan/80 hover:text-cyan"
            href="https://github.com/lubod/met-hub"
          >
            met-hub
          </a>
        </p>
        <p className="text-white/70 text-sm leading-relaxed">
          {t("about.currentlySee")}
          <span className="block mt-1 text-white/50">GoGEN ME 3900 · GARNI 1025 Arcus · Weather Underground / Ecowitt · JSON</span>
        </p>
        <p className="text-white/70 text-sm leading-relaxed">
          {t("about.signInHint")}
        </p>
      </div>
      <Myhr />
      <div className="metric-label text-center">v{pkg.version}</div>
    </Container>
  );
});

export default About;

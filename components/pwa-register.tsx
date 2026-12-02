"use client";
import { useEffect } from "react";

/** Registers the phone-install service worker (public/sw.js). Skipped in the
 *  Electron shell, which has no use for it, and on insecure origins where
 *  browsers refuse service workers anyway. */
export default function PwaRegister() {
	useEffect(() => {
		if (!("serviceWorker" in navigator) || window.lh) return;
		void navigator.serviceWorker.register("/sw.js").catch(() => {});
	}, []);
	return null;
}

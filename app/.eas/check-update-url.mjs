if (process.env.EAS_BUILD_PROFILE === "production") {
  const value = process.env.EXPO_PUBLIC_UPDATE_URL;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || value.replace(/\/$/, "") !== url.origin) {
    throw new Error("Set EXPO_PUBLIC_UPDATE_URL to the HTTPS update origin");
  }
}

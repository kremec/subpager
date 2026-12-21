if (
  process.env.EAS_BUILD_PROFILE === "production" &&
  !/^https:\/\/gist\.githubusercontent\.com\/[\w-]+\/[a-f0-9]{32}\/raw\/subpager\.json$/.test(
    process.env.EXPO_PUBLIC_UPDATE_URL,
  )
) {
  throw new Error(
    "Set EXPO_PUBLIC_UPDATE_URL to the unlisted app gist's raw URL",
  );
}

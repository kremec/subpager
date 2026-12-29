module.exports = {
  extraSources: [
    {
      type: "dir",
      filePath: "src/modules",
      reasons: ["Inline native modules"],
    },
    { type: "file", filePath: "eas.json", reasons: ["Build profiles"] },
  ],
};

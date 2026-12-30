import firebaseRulesPlugin from "@firebase/eslint-plugin-security-rules";

export default [
  {
    ignores: [
      "dist/**/*",
      "dist-server/**/*",
      "android/**/*",
      "ios/**/*",
      "flutter_project/**/*",
      "functions/**/*",
      "storage.rules",
    ],
  },
  firebaseRulesPlugin.configs["flat/recommended"],
];

import tseslint from "typescript-eslint";

export default tseslint.config({
  files: ["src/**/*.ts", "scripts/**/*.ts"],
  extends: [tseslint.configs.base],
  rules: {
    curly: ["error", "all"],
  },
});

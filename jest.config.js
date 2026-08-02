/**
 * tsconfig.json tem rootDir: "src", o que faz o TypeScript recusar compilar arquivos
 * de tests/ (erro TS6059 "File is not under rootDir"). tsconfig.test.json existe só
 * pra isso: mesmo compilerOptions, mas sem essa restrição.
 * @type {import('jest').Config}
 */
module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/tests"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.test.json" }],
  },
};

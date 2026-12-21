// [LAW:verifiable-goals] Resolve the recipe outside the checkout. Neither
// the typechecker nor esbuild can borrow a workspace alias or a private file.
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,copyFileSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {buildSync} from "esbuild";

const dir=mkdtempSync(join(tmpdir(),"motion-consumer-"));
const source=resolve("examples/crosswind");
const output=join(source,"dist");
try {
  // Pack a clean build even when this entry point is run directly.
  rmSync(resolve("packages/motion/dist"),{force:true,recursive:true});
  execFileSync("pnpm",["motion:build"],{stdio:"inherit"});
  const archive=execFileSync("npm",["pack","--silent","--ignore-scripts","--pack-destination",dir],{
    cwd:resolve("packages/motion"), encoding:"utf8"
  }).trim();
  for(const file of ["package.json","main.tsx","panel.tsx","station.ts","tracers.ts","one-button.ts"])
    copyFileSync(join(source,file),join(dir,file));
  execFileSync("npm",["install","--prefer-offline","--ignore-scripts","--no-audit","--no-fund","./"+archive],{cwd:dir,stdio:"inherit"});
  execFileSync(process.execPath,[resolve("node_modules/typescript/bin/tsc"),"--strict","--noEmit","--module","esnext","--moduleResolution","bundler","--target","es2022","--lib","esnext,dom,dom.iterable","--jsx","react-jsx","main.tsx","one-button.ts"],{cwd:dir,stdio:"inherit"});
  mkdirSync(output,{recursive:true});
  for (const file of ["index.html","station.css"]) copyFileSync(join(source,file), join(output,file));
  buildSync({
    absWorkingDir:dir,entryPoints:["main.tsx"],outfile:join(output,"main.js"),bundle:true,
    minify:true,platform:"browser",target:"es2022",jsx:"automatic",
    define:{"process.env.NODE_ENV":'"production"'}
  });
  console.log("Built from",archive,"at",join(output,"index.html"));
} finally {
  rmSync(dir,{recursive:true,force:true});
}

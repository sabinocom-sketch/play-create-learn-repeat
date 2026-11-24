import {defineConfig} from 'vitest/config';export default defineConfig({test:{include:['tests/**/*.test.ts'],hookTimeout:60_000,fileParallelism:false,maxWorkers:1}});

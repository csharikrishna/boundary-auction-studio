import {parentPort,workerData} from "node:worker_threads";
import {renderPdf,renderXlsx} from "./render.js";
import type {Archive} from "./projection.js";
const {archive,format}=workerData as {archive:Archive;format:"pdf"|"xlsx"};
parentPort?.postMessage(format==="pdf"?renderPdf(archive):renderXlsx(archive));

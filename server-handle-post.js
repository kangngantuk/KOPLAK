
import EXPRESS from "express";
import {open} from "lmdb";
import chalk from 'chalk';
import getPort from 'get-port';
import Queue from 'queue';
import { createHash } from 'crypto';

import KEYWORD_STREAM from "./CONFIG/KEYWORD_STREAM.js";
import BACKLINK_BERSAMA from "./CONFIG/BACKLINK_BERSAMA.js";
import SECRET_API_POST from "./CONFIG/SECRET_API_POST.js";
import CONFIG_INDEXNOW from "./CONFIG/INDEXNOW.js";
import CONFIG_WEB from "./CONFIG/WEB.js";
import CLIENT_WS from "./CORE/CLIENT_WS.js";
import SERVER_WS from "./CORE/SERVER_WS.js";

let SOCKET_SERVER_AGC_APP;
let SOCKET_SERVER_STREAM_KW;
let SOCKET_SERVER_BACKLINK_BERSAMA;

const QUEUE_SAVE_BACKLINK = new Queue({
  concurrency: 1,
  autostart: true,
});

(async ()=>{
	let COUNTER  = await open('DATABASE/COUNTER', {
		createIfMissing: true,
		compression: true
	});
	let TOTAL_POST = COUNTER.get("total");
	if(TOTAL_POST==undefined){
		TOTAL_POST=0;
		await new Promise((resolve)=>{
			COUNTER.transaction(() => {
        		COUNTER.put("total",0);
		    }).then(()=>{
		        resolve();
		    }).catch((e)=>{
		        resolve();
		    });
		});
	};
	let PERMALINK_TO_ID = await open('DATABASE/PERMALINK-TO-ID', {
		createIfMissing: true,
		compression: true
	});
	let CONTENT = await open('DATABASE/CONTENT', {
		createIfMissing: true,
		compression: true
	});
	let META_FILE = await open('DATABASE/META-FILE', {
		createIfMissing: true,
		compression: true
	});
	let TEMP_SITEMAP_URLSET =  await open('DATABASE/TEMP-SITEMAP-URLSET', {
		createIfMissing: true,
		compression: true
	});
	let TEMP_BACKLINK_BERSAMA =  await open('DATABASE/TEMP-BACKLINK-BERSAMA', {
		createIfMissing: true,
		compression: true
	});
	let TEMP_KW_COSTOM =  await open('DATABASE/TEMP-KW-COSTOM/DATA', {
		createIfMissing: true,
		compression: true
	});
	const ACCEPT_PORT = await getPort();
	await new Promise((resolve)=>{
		COUNTER.transaction(() => {
    		COUNTER.put("ACCEPT-PORT",ACCEPT_PORT);
	    }).then(()=>{
	        resolve();
	    }).catch((e)=>{
	        resolve();
	    });
	});
	const SERVER = EXPRESS().listen(ACCEPT_PORT,(e)=>{
		if(e){
			console.error( chalk.red("❌ Gagal menjalankan server:", e.message || e) );
            process.exit(1);
		};
		console.log( chalk.green("Server HANDLE POST running on port"), chalk.yellow(ACCEPT_PORT) );
		SOCKET_SERVER_STREAM_KW = CLIENT_WS.CONNECT_TO_SERVER_STREAM_KW(KEYWORD_STREAM).on("keyword",(data)=>{
			SERVER_WS.JOB_GENERATE(data);
		});
		if(BACKLINK_BERSAMA.STATUS){
			SOCKET_SERVER_BACKLINK_BERSAMA = CLIENT_WS.CONNECT_TO_SERVER_BACKLINK_BERSAMA(BACKLINK_BERSAMA).on("JOB_STORE_BACKLINK",(data)=>{
				if(
					data?.URL && 
					typeof data.URL === "string" &&
					data?.TITLEURL_USER && 
					typeof data.TITLEURL_USER === "string" &&
					data?.URL_USER &&
					typeof data.URL_USER === "string" 
				){
					QUEUE_SAVE_BACKLINK.push(async (cb) => {
						await new Promise(async (done)=>{
							let hashUrl = createHash('sha256').update(data.URL).digest('hex');
							let readyHash = TEMP_BACKLINK_BERSAMA.doesExist(hashUrl);
							if(readyHash==false){
								// save TEMP_BACKLINK_BERSAMA -----------------------------------
								await new Promise((resolve)=>{
									TEMP_BACKLINK_BERSAMA.transaction(() => {
										TEMP_BACKLINK_BERSAMA.put(hashUrl,{
											t : data.TITLEURL_USER,
											u : data.URL_USER
										});
									}).then(()=>{
										resolve();
									}).catch((e)=>{
										resolve();
									});
								});
								SERVER_WS.JOB_BACKLINK({
									t : data.TITLEURL_USER,
									u : data.URL_USER
								});
							};
							done();
						});
						cb();
					});
				};
			});
		};
		SECRET_API_POST.INDEXNOW = CONFIG_INDEXNOW;
		SECRET_API_POST.WEB = CONFIG_WEB;
		SECRET_API_POST.BACKLINK_BERSAMA = BACKLINK_BERSAMA;
		SERVER_WS.INIT(
			SERVER,
			SECRET_API_POST,
			COUNTER,
			TOTAL_POST,
			PERMALINK_TO_ID,
			CONTENT,
			META_FILE,
			CLIENT_WS,
			TEMP_SITEMAP_URLSET,
			TEMP_KW_COSTOM
		);
		process.send('ready');
	});
	
})();
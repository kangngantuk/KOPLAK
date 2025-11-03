
import fs from "fs";
import {open} from "lmdb";
import { createHash } from 'crypto';
import CONFIG_MODULE from "./CORE/CONFIG.js";
import CLIENT_WS from "./CORE/CLIENT_WS.js";
import DATABASE from "./CORE/DATABASE.js";

const DIR = process.cwd();
const DIR_FOLDER = DIR+"/CONFIG/KEYWORD-COSTOM";

(async ()=>{

	let TEMP_KW_COSTOM_COUNT =  await open('DATABASE/TEMP-KW-COSTOM/COUNT', {
		createIfMissing: true,
		compression: true
	});
	let COUNT = TEMP_KW_COSTOM_COUNT.get("TOTAL");
	if(COUNT==undefined){
		COUNT = 0;
		await new Promise((resolve)=>{
			TEMP_KW_COSTOM_COUNT.transaction(() => {
				TEMP_KW_COSTOM_COUNT.put("TOTAL",COUNT);
			}).then(()=>{
				resolve();
			}).catch((e)=>{
				resolve();
			});
		});
	};
	let TEMP_KW_COSTOM =  await open('DATABASE/TEMP-KW-COSTOM/DATA', {
		createIfMissing: true,
		compression: true
	});
	console.log("[APP KEYWORD COSTOM] INIT DATA KW...");
	let count_add_kw = 0;
	const LIST_FILE = await fs.readdirSync(DIR_FOLDER);
	for(let FILE of LIST_FILE){
		const DIR_FILE = DIR_FOLDER+"/"+FILE;
		let STR_FILE = await fs.readFileSync(DIR_FILE,"utf-8");
		const LINES = STR_FILE.split(/\r?\n/);
		for (const LINE of LINES) {
	        const KW = LINE?.replace(/\s+/g, ' ')?.trim();
	        if(KW){
	        	const hash_kw = createHash('sha256').update(KW).digest('hex');
	        	const is_ready_kw_costom = TEMP_KW_COSTOM.doesExist(hash_kw||"");
	        	if(!is_ready_kw_costom){
	        		await new Promise((resolve)=>{
						TEMP_KW_COSTOM.transaction(() => {
							TEMP_KW_COSTOM.put(hash_kw,{
			        			status : "pending", // "pending", "running", success", "error"
			        			kw : KW,
			        			bw : null
			        		});
						}).then(()=>{
							count_add_kw +=1;
							COUNT += 1;
							console.log("[APP KEYWORD COSTOM] ADD++ KW :","[",count_add_kw,"]",KW);
							resolve();
						}).catch((e)=>{
							resolve();
						});
					});
					await new Promise((resolve)=>{
						TEMP_KW_COSTOM_COUNT.transaction(() => {
							TEMP_KW_COSTOM_COUNT.put("TOTAL",COUNT);
						}).then(()=>{
							resolve();
						}).catch((e)=>{
							resolve();
						});
					});
	        	};
	        };
	    };
	};
	console.log("[APP KEYWORD COSTOM] TOTAL KW :",COUNT);
	console.log("[APP KEYWORD COSTOM] TOTAL ADD++ KW :",count_add_kw);
	console.log("[APP KEYWORD COSTOM] INIT DATA KW DONE...");

	const CONFIG = CONFIG_MODULE.INIT();
	await DATABASE.INIT();
	let SOCKET_SERVER_HANDLE_POST;
	process.send('ready');
	while(true){
		if(!SOCKET_SERVER_HANDLE_POST){
			let ACCEPT_PORT = DATABASE.getAcceptPort();
			SOCKET_SERVER_HANDLE_POST = CLIENT_WS.CONNECT_TO_SERVER_HANDLE_POST(CONFIG,ACCEPT_PORT,"APP KEYWORD COSTOM")
			.on("connect",async ()=>{
				SOCKET_SERVER_HANDLE_POST.emit("INIT-KW-COSTOM",true);
			})
			.on("disconnect", () => {
				try {
					SOCKET_SERVER_HANDLE_POST.disconnect();
					SOCKET_SERVER_HANDLE_POST.removeAllListeners();
				}catch(e){};
				SOCKET_SERVER_HANDLE_POST=null
			});
		};
		await new Promise(resolve=>setTimeout(resolve,5000));
	};
})();
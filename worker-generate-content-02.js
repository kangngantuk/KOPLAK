
import fs from "fs";
import {open} from "lmdb";
import Queue from 'queue';
import Table from 'cli-table3';
import CHALK from "chalk";

import CONFIG_MODULE from "./CORE/CONFIG.js";
import CONFIG_WORKER from "./CONFIG/WORKER.js";
import CLIENT_WS from "./CORE/CLIENT_WS.js";

const KEY_BASE = 'worker-2';
const BASE_WORKER = CONFIG_WORKER[KEY_BASE];
const CONFIG_AI = await (await import(BASE_WORKER.TARGET_MODUL_AI+"/EXPORT.js")).default(BASE_WORKER.TARGET_MODUL_AI);
const CORE_GENERATE_CONTENT = await import(BASE_WORKER.TARGET_MODUL_AI+"/CORE-GENERATE.js");
const BASE_DIR_APIKEY = BASE_WORKER.BASE_DIR_APIKEY;
let LIST_APIKEY = [];
let MAP_APIKEY = 0;

let SOCKET_SERVER_HANDLE_POST;
const QUEUE_GENERATE_GLOBAL = new Queue({
  concurrency: BASE_WORKER?.QUEUE_CONCURRENCY || 1,
  autostart: true,
});

const QUEUE_GENERATE_COSTOM_KW = new Queue({
  concurrency: BASE_WORKER?.QUEUE_CONCURRENCY || 1,
  autostart: true,
});

function splitLines(str, { trim = false, skipEmpty = false } = {}) {
  let lines = str.split(/\r?\n/);
  if (trim) lines = lines.map(line => line.trim());
  if (skipEmpty) lines = lines.filter(line => line !== '');
  return lines;
};
function getNextApiKey() {
  if (LIST_APIKEY.length === 0) return null;
  const apiKey = LIST_APIKEY[MAP_APIKEY];
  MAP_APIKEY = (MAP_APIKEY + 1) % LIST_APIKEY.length;
  return apiKey;
};
const truncate = (str, max = 20) => {
  return typeof str === 'string' && str.length > max
    ? CHALK.gray("..." + str.slice(-(max - 3)))
    : str;
};

(async ()=>{
	const COUNTER  = await open('DATABASE/COUNTER', {
		readOnly: true,
		compression: true
	});
	const TEMP_KW_COSTOM =  await open('DATABASE/TEMP-KW-COSTOM/DATA', {
		readOnly: true,
		compression: true
	});

	// checks file apikey-----------------------------------------------
	try{
		const READY_FILE_APIKEY = await fs.existsSync(BASE_DIR_APIKEY);
		if(READY_FILE_APIKEY){
			let STR = await fs.readFileSync(BASE_DIR_APIKEY,"utf-8");
			LIST_APIKEY = splitLines(STR, { trim: true, skipEmpty: true });
		};
	}catch(e){};
	//------------------------------------------------------------------

	const CONFIG = CONFIG_MODULE.INIT();
	process.send('ready');

	(async ()=>{
		while(BASE_WORKER.STATUS==true){
			for(let {key,value} of TEMP_KW_COSTOM.getRange({snapshot:false})){
				if(value?.bw!=null && value?.status=="running" && value.bw==KEY_BASE && BASE_WORKER.STATUS==true){

					let data = {
				    kw: value.kw,
				    content: null,
				    category: []
				  };
					data.sourch = 'keyword costom';
					const TARGET_API = getNextApiKey();
					if(TARGET_API){
						QUEUE_GENERATE_COSTOM_KW.push(async (cb) => {
							await new Promise(async(resolve)=>{

								// console.log("Generate kw :",data.kw)

								const RESULTS_GENERATE = await CORE_GENERATE_CONTENT.default(
									TARGET_API,
									CONFIG_AI,
									BASE_WORKER,
									data
								);
								if(RESULTS_GENERATE?.contents && RESULTS_GENERATE.contents?.length>=BASE_WORKER.MIN_OUTPUT_LENGTH){

									// log hasil akhir generate jika berhasil -------------------------------------
							    const table = new Table({
							      head: [CHALK.green('TYPE'), CHALK.green('✅ Generate success!')],
							      colWidths: [15, 50],
							      wordWrap: true,
							    });
							    table.push(
							     [CHALK.white('WORKER'), CHALK.green(BASE_WORKER.NAME)],
							     [CHALK.white('SOURCH'), CHALK.green(data?.sourch || "Unknown")],
							     [CHALK.white('KW'), CHALK.green(data?.kw || "Unknown")],
							     [CHALK.white('TITLE GENERATE'), CHALK.green(RESULTS_GENERATE?.title || data?.kw)],
							     [CHALK.white('CONTENT GENERATE LENGTH'), CHALK.green(RESULTS_GENERATE.contents.length)],
							     [CHALK.white('MODEL AI'), CHALK.green(RESULTS_GENERATE?.useModel || "Unknown")],
							    );
							    console.log(table.toString());
							    //-----------------------------------------------------------------------------

							    // kirimkan ke server handle post untuk di publish ----------------------------
							    if(SOCKET_SERVER_HANDLE_POST && SOCKET_SERVER_HANDLE_POST?.connected){
							    	RESULTS_GENERATE.title_original = data?.kw || null;
							    	RESULTS_GENERATE.category = data?.category || [];
							    	RESULTS_GENERATE.USE_TITLE_RECOMENDED_AI = BASE_WORKER?.USE_TITLE_RECOMENDED_AI || false;
							    	RESULTS_GENERATE.CAPITALIZE_TITLE = BASE_WORKER?.CAPITALIZE_TITLE || false;
							    	RESULTS_GENERATE.SOURCH = BASE_WORKER.NAME || "UNKNOW";
							    	RESULTS_GENERATE.KW = data?.kw || null;
							    	if(SOCKET_SERVER_HANDLE_POST?.connected){
							    		SOCKET_SERVER_HANDLE_POST.emit("POST-JOB",RESULTS_GENERATE);
							    	};
							    };
							    //-----------------------------------------------------------------------------

								}else{
									// log hasil akhir generate jika gagal ----------------------------------------
							    const table = new Table({
							      head: [CHALK.red('TYPE'), CHALK.red('❗ERROR GENERATE!')],
							      colWidths: [15, 50],
							      wordWrap: true,
							    });
							    table.push(
							     [CHALK.white('WORKER'), CHALK.blue(BASE_WORKER.NAME)],
							     [CHALK.white('SOURCH'), data?.sourch || "Unknown"],
							     [CHALK.white('KW'), data?.kw || "Unknown"],
							     [CHALK.white('MODEL AI'), CHALK.green(RESULTS_GENERATE?.useModel || "Unknown")],
							     [CHALK.white('REASON'), CHALK.red(`Generated output has ${RESULTS_GENERATE?.contents?.length} characters, which is below the required minimum length of ${BASE_WORKER.MIN_OUTPUT_LENGTH}`+`.\n------\nHasil akhir generate AI memiliki panjang ${RESULTS_GENERATE?.contents?.length} karakter. Panjang karakter hasil generate AI yang dapat diterima adalah >= ${BASE_WORKER.MIN_OUTPUT_LENGTH} karakter.`)],
							    );
							    console.log(table.toString());
							    if(SOCKET_SERVER_HANDLE_POST?.connected){
							    	SOCKET_SERVER_HANDLE_POST.emit("ERROR-GENERATE-KW-COSTOM",data?.kw||null);
							    };
							    //-----------------------------------------------------------------------------
								};
								await new Promise(resolve2=>setTimeout(resolve2,BASE_WORKER?.PAUSE_AFTER_GENERATE||5000));
								resolve();
							});
							cb();
						});

					}else{
						// log jika apikey tidak ada --------------------------------------------------
						const table = new Table({
						  head: [CHALK.red('TYPE'), CHALK.red('ERROR!!! GENERATE JOB CONTENT')],
						  colWidths: [15, 50],
						  wordWrap: true,
						});
						table.push(
							[CHALK.white('WORKER'), CHALK.blue(BASE_WORKER.NAME)],
							[CHALK.white('SOURCH'), data?.sourch || "Unknown"],
							[CHALK.white('KW'), data?.kw || "Unknown"],
							[CHALK.white('USING APIKEY'), CHALK.red('APIKEY NOT FOUND!')]
						);
						console.log(table.toString());
						//-----------------------------------------------------------------------------
					};

					while(QUEUE_GENERATE_COSTOM_KW.length!=0 && QUEUE_GENERATE_COSTOM_KW.length>=BASE_WORKER?.QUEUE_CONCURRENCY){
						// console.log("Waiting generate :",QUEUE_GENERATE_COSTOM_KW.length)
						await new Promise(resolve=>setTimeout(resolve,1000));
					};
					// console.log("next generate>>>>>>>>>")
				};
			};
			await new Promise(resolve=>setTimeout(resolve,5000));
		};
	})();

	while(BASE_WORKER.STATUS==true){
		if(!SOCKET_SERVER_HANDLE_POST || SOCKET_SERVER_HANDLE_POST?.connected==false){
			let ACCEPT_PORT = COUNTER.get("ACCEPT-PORT");
			SOCKET_SERVER_HANDLE_POST = CLIENT_WS.CONNECT_TO_SERVER_HANDLE_POST(CONFIG,ACCEPT_PORT,BASE_WORKER.NAME).on("disconnect", () => {
				try {
					SOCKET_SERVER_HANDLE_POST.disconnect();
					SOCKET_SERVER_HANDLE_POST.removeAllListeners();
				}catch(e){};
				SOCKET_SERVER_HANDLE_POST=null;
			})
			.on("STATUS-KW-COSTOM", async (kw, callback) => {
				callback({
		      KEY_BASE : KEY_BASE
		    });
			})
			.on("JOB-GENERATE",(data_kw)=>{

				let data = data_kw.data;
				data.sourch = data_kw?.sourch || "Unknown";
				const TARGET_API = getNextApiKey();
				if(TARGET_API){


					// KIRIM KE ANTRIAN UNTUK DI GENERATE ---------------------------------------
					QUEUE_GENERATE_GLOBAL.push(async (cb) => {
						await new Promise(async(resolve)=>{
							const RESULTS_GENERATE = await CORE_GENERATE_CONTENT.default(
								TARGET_API,
								CONFIG_AI,
								BASE_WORKER,
								data
							);
							if(RESULTS_GENERATE?.contents && RESULTS_GENERATE.contents?.length>=BASE_WORKER.MIN_OUTPUT_LENGTH){

								// log hasil akhir generate jika berhasil -------------------------------------
						    const table = new Table({
						      head: [CHALK.green('TYPE'), CHALK.green('✅ Generate success!')],
						      colWidths: [15, 50],
						      wordWrap: true,
						    });
						    table.push(
						     [CHALK.white('WORKER'), CHALK.green(BASE_WORKER.NAME)],
						     [CHALK.white('SOURCH'), CHALK.green(data?.sourch || "Unknown")],
						     [CHALK.white('KW'), CHALK.green(data?.kw || "Unknown")],
						     [CHALK.white('TITLE GENERATE'), CHALK.green(RESULTS_GENERATE?.title || data?.kw)],
						     [CHALK.white('CONTENT GENERATE LENGTH'), CHALK.green(RESULTS_GENERATE.contents.length)],
						    );
						    console.log(table.toString());
						    //-----------------------------------------------------------------------------

						    // kirimkan ke server handle post untuk di publish ----------------------------
						    if(SOCKET_SERVER_HANDLE_POST && SOCKET_SERVER_HANDLE_POST?.connected){
						    	RESULTS_GENERATE.title_original = data?.kw || null;
						    	RESULTS_GENERATE.category = data?.category || [];
						    	RESULTS_GENERATE.USE_TITLE_RECOMENDED_AI = BASE_WORKER?.USE_TITLE_RECOMENDED_AI || false;
						    	RESULTS_GENERATE.CAPITALIZE_TITLE = BASE_WORKER?.CAPITALIZE_TITLE || false;
						    	RESULTS_GENERATE.SOURCH = BASE_WORKER.NAME || "UNKNOW";
						    	RESULTS_GENERATE.KW = data?.kw || null;
						    	SOCKET_SERVER_HANDLE_POST.emit("POST-JOB",RESULTS_GENERATE);
						    };
						    //-----------------------------------------------------------------------------

							}else{
								// log hasil akhir generate jika gagal ----------------------------------------
						    const table = new Table({
						      head: [CHALK.red('TYPE'), CHALK.red('❗ERROR GENERATE!')],
						      colWidths: [15, 50],
						      wordWrap: true,
						    });
						    table.push(
						     [CHALK.white('WORKER'), CHALK.blue(BASE_WORKER.NAME)],
						     [CHALK.white('SOURCH'), data?.sourch || "Unknown"],
						     [CHALK.white('KW'), data?.kw || "Unknown"],
						     [CHALK.white('REASON'), CHALK.red(`Generated output has ${RESULTS_GENERATE?.contents?.length} characters, which is below the required minimum length of ${BASE_WORKER.MIN_OUTPUT_LENGTH}`+`.\n------\nHasil akhir generate AI memiliki panjang ${RESULTS_GENERATE?.contents?.length} karakter. Panjang karakter hasil generate AI yang dapat diterima adalah >= ${BASE_WORKER.MIN_OUTPUT_LENGTH} karakter.`)],
						    );
						    console.log(table.toString());
						    SOCKET_SERVER_HANDLE_POST.emit("ERROR-GENERATE-KW-COSTOM",data?.kw||null);
						    //-----------------------------------------------------------------------------
							};
							await new Promise(resolve2=>setTimeout(resolve2,BASE_WORKER?.PAUSE_AFTER_GENERATE||5000));
							resolve();
						});
						cb();
					});
					//---------------------------------------------------------------------------

					// log jika apikey ada ------------------------------------------------------
					const table = new Table({
					  head: [CHALK.cyan('TYPE'), CHALK.cyan('ADD++ JOB GENERATE CONTENT')],
					  colWidths: [15, 50],
					  wordWrap: true,
					});
					table.push(
						[CHALK.white('WORKER'), CHALK.blue(BASE_WORKER.NAME)],
						[CHALK.white('SOURCH'), data?.sourch || "Unknown"],
						[CHALK.white('KW'), data?.kw || "Unknown"],
						[CHALK.white('CATEGORY'), data?.category?.join(",") || null],
						[CHALK.white('USING APIKEY'), truncate(TARGET_API) + " [ "+ MAP_APIKEY +" - "+LIST_APIKEY.length+" ] "],
						[CHALK.white('JOB QUEUE'), CHALK.green(QUEUE_GENERATE_GLOBAL.length)]
					);
					console.log(table.toString());
					//-----------------------------------------------------------------------------

				}else{

					// log jika apikey tidak ada --------------------------------------------------
					const table = new Table({
					  head: [CHALK.red('TYPE'), CHALK.red('ERROR!!! GENERATE JOB CONTENT')],
					  colWidths: [15, 50],
					  wordWrap: true,
					});
					table.push(
						[CHALK.white('WORKER'), CHALK.blue(BASE_WORKER.NAME)],
						[CHALK.white('SOURCH'), data?.sourch || "Unknown"],
						[CHALK.white('KW'), data?.kw || "Unknown"],
						[CHALK.white('USING APIKEY'), CHALK.red('APIKEY NOT FOUND!')]
					);
					console.log(table.toString());
					//-----------------------------------------------------------------------------

				};
			});
		};
		await new Promise(resolve=>setTimeout(resolve,5000));
	};
})();
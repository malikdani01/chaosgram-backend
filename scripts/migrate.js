require('dotenv').config(); const {migrate,close}=require('../src/db');
migrate().then(()=>{console.log('migrations ok');return close();}).catch(e=>{console.error(e);process.exit(1);});

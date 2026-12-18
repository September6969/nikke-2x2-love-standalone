const fs = require('node:fs');
const path = require('node:path');

function createProgressFileStore(getUserDataDir) {
  function getSaveFile() {
    const dir = path.join(getUserDataDir(), 'saves');
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, 'progress.json');
  }

  return {
    read() {
      const saveFile = getSaveFile();
      if (!fs.existsSync(saveFile)) return null;
      try {
        return JSON.parse(fs.readFileSync(saveFile, 'utf-8'));
      } catch {
        return null;
      }
    },
    write(payload) {
      const saveFile = getSaveFile();
      const tmp = saveFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmp, saveFile);
      return true;
    },
    remove() {
      const saveFile = getSaveFile();
      if (fs.existsSync(saveFile)) fs.unlinkSync(saveFile);
      return true;
    },
  };
}

module.exports = { createProgressFileStore };

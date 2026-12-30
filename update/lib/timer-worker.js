// A page timer in a background tab is held back to one a second or slower; a worker's is not. {id, ms} in, id back.
onmessage = (e) => { const { id, ms } = e.data; setTimeout(() => postMessage(id), ms); };

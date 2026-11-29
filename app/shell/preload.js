'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const chamar = (canal) => (arg) => ipcRenderer.invoke(canal, arg);

contextBridge.exposeInMainWorld('shell', {
  trocar: (aba) => ipcRenderer.invoke('shell:trocar', aba),
  info: () => ipcRenderer.invoke('shell:info'),
  aoMudarAba: (fn) => ipcRenderer.on('shell:aba', (_e, aba) => fn(aba)),
  aoContador: (fn) => ipcRenderer.on('shell:contador', (_e, c) => fn(c)),
  aoPainel: (fn) => ipcRenderer.on('shell:painel', (_e, p) => fn(p)),
  aoConta: (fn) => ipcRenderer.on('shell:conta', (_e, c) => fn(c)),
  aoAtualizacao: (fn) => ipcRenderer.on('shell:atualizacao', (_e, s) => fn(s)),
  instalarAtualizacao: () => ipcRenderer.invoke('shell:instalarAtualizacao'),
  aoSom: (fn) => ipcRenderer.on('shell:som', () => fn()),
  avisos: { ler: () => ipcRenderer.invoke('shell:avisos:ler'), salvar: (d) => ipcRenderer.invoke('shell:avisos:salvar', d), testar: () => ipcRenderer.invoke('shell:avisos:testar') },
  procurarAtualizacao: () => ipcRenderer.invoke('shell:procurarAtualizacao'),
  configDisparo: () => ipcRenderer.invoke('shell:configDisparo'),
  conta: {
    estado: chamar('conta:estado'),
    situacao: chamar('conta:situacao'),
    entrar: chamar('conta:entrar'),
    primeiroAdmin: chamar('conta:primeiroAdmin'),
    sair: chamar('conta:sair'),
    senha: chamar('conta:senha'),
    menu: chamar('conta:menu'),
    painel: chamar('conta:painel'),
    diagnostico: chamar('conta:diagnostico'),
    respostas: { ler: chamar('conta:respostas:ler'), salvar: chamar('conta:respostas:salvar') },
    telegram: { eu: chamar('conta:telegram:eu'), modo: chamar('conta:telegram:modo'), ligar: chamar('conta:telegram:ligar'), testar: chamar('conta:telegram:testar'), desligar: chamar('conta:telegram:desligar') },
    equipe: { listar: chamar('conta:equipe:listar'), criar: chamar('conta:equipe:criar'), alterar: chamar('conta:equipe:alterar') },
  },
});

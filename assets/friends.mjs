import { openSocket } from './transport.mjs';
export function selectedIcePath(report) {
  const rows=[...report.values()];
  const transport=rows.find(r=>r.type==='transport' && r.selectedCandidatePairId);
  const nominated=rows.filter(r=>r.type==='candidate-pair' && r.state==='succeeded' && r.nominated);
  const pair=(transport && report.get(transport.selectedCandidatePairId)) ??
    rows.find(r=>r.type==='candidate-pair' && r.selected===true) ?? (nominated.length===1?nominated[0]:null);
  const types=[report.get(pair?.localCandidateId)?.candidateType,report.get(pair?.remoteCandidateId)?.candidateType];
  if (!types.every(t=>['host','srflx','prflx','relay'].includes(t))) return null;
  const mode=types.includes('relay')?'中繼':'直連';
  return mode+'（'+types.join(' / ')+'）';
}
export class FriendsClient {
  constructor({ media, snapshot, remote, message, closed, replaced, connected, declined, connectionState, icePath }) {
    this.media = media; this.paused=false; this.onSnapshot = snapshot; this.onRemote = remote;
    this.message = message; this.onClosed = closed; this.onReplaced = replaced; this.peers = new Map();
    this.onConnected = connected; this.onDeclined = declined; this.onConnectionState = connectionState; this.onIcePath=icePath;
    this.accepting = new Map(); this.outgoing = new Map(); this.sharing = new Set(); this.audioSharing = new Set(); this.trackUpdates = Promise.resolve(); this.generation = 0; this.running = false; this.queue = Promise.resolve();
  }

  connect() {
    this.disconnect(); this.running = true;
    const generation = ++this.generation;
    const ws = this.ws = openSocket('/api/friends/stream');
    ws.onmessage = event => {
      this.queue = this.queue.then(async () => {
        if (generation !== this.generation) return;
        const data = JSON.parse(event.data);
        if (data.type === 'ready') {
          this.userId = data.user_id; this.iceServers = data.ice_servers;
          this.ping = setInterval(() => this.send({ type: 'ping' }), 3000);
        } else if (data.type === 'snapshot') {
          this.friends = data.friends;
          for (const [id, until] of this.outgoing) if (Date.now() >= until) this.outgoing.delete(id);
          for (const id of this.sharing) {
            if (!data.friends.some(friend => friend.id === id && friend.status !== 'Offline')) this.sharing.delete(id);
          }
          this.onSnapshot(data);
          for (const [id, peer] of this.peers) {
            const friend = data.friends.find(u => u.id === peer.userId);
            if (!friend || friend.status === 'Offline') this.hangup(id);
          }
        } else if (data.type === 'share-sent') this.message('分享請求已送出，等待好友回覆。');
        else if (data.type === 'share-declined') {
          this.accepting.delete(data.request_id); this.outgoing.delete(data.peer);
          this.onDeclined?.(data);
        } else if (data.type === 'call') await this.createPeer(data);
        else if (data.type === 'signal') await this.receiveSignal(data);
        else if (data.type === 'hangup') this.closePeer(data.call_id);
        else if (data.type === 'media') {
          const peer = this.peers.get(data.call_id);
          if (peer) {
            peer.remoteVideo = data.video === true;
            peer.remoteAudio = data.audio === true;
            peer.remotePaused = data.paused === true;
            this.onRemote({ userId: peer.userId, media: { video: data.video, audio: data.audio, paused: peer.remotePaused } });
          }
        } else if (data.type === 'error' && data.code === 'SESSION_REPLACED') {
          this.disconnect();
          this.onReplaced?.(data.message);
        } else if (data.type === 'error') this.message(data.message);
      }).catch(error => this.message(`好友影音操作失敗：${error.message}`));
    };
    ws.onclose = () => {
      if (generation !== this.generation) return;
      clearInterval(this.ping); this.accepting.clear(); this.outgoing.clear(); this.sharing.clear(); this.audioSharing.clear(); this.closeAll(); this.onClosed?.();
      if (this.running) this.retry = setTimeout(() => this.connect(), 3000);
    };
    ws.onerror = () => this.message('好友連線暫時中斷，正在重連。');
  }

  send(data) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(data));
    return true;
  }

  peerFor(userId) { return [...this.peers.values()].find(peer => peer.userId === userId); }

  requestShare(userId) {
    if (!globalThis.RTCPeerConnection) { this.message('此瀏覽器不支援 WebRTC。'); return false; }
    if (!this.send({ type: 'share-request', to: userId })) { this.message('好友連線尚未就緒。'); return false; }
    this.outgoing.set(userId, Date.now() + 92000);
    return true;
  }

  respond(request, accept) {
    if (accept) this.accepting.set(request.id, request.sender);
    if (this.send({ type: 'share-respond', request_id: request.id, accept })) return true;
    this.accepting.delete(request.id);
    this.message('好友連線尚未就緒。');
    return false;
  }

  select(userId) {
    const peer = this.peerFor(userId);
    if (peer) {
      this.onRemote({ userId, stream: peer.stream });
      this.onIcePath?.(userId,peer.icePath);
    }
  }

  async createPeer({ call_id: id, peer: userId, initiator, request_id, ice_servers }) {
    if (this.peers.has(id)) return;
    const pc = new RTCPeerConnection({ iceServers: ice_servers ?? this.iceServers ?? [] });
    const peer = { pc, userId, stream: new MediaStream(), makingOffer: false, ignoreOffer: false,
      settingAnswer: false, polite: this.userId > userId, candidates: [], timeout: null };
    this.peers.set(id, peer);
    const consent = initiator ? this.outgoing.delete(userId) : this.accepting.get(request_id) === userId;
    if (request_id) this.accepting.delete(request_id);
    if (!consent || !this.media.videoOn || document.hidden) { this.hangup(id); return; }
    this.sharing.add(userId);
    pc.ontrack = ({ track }) => {
      if (!peer.stream.getTracks().some(t => t.id === track.id)) peer.stream.addTrack(track);
      // Audio mute/unmute must not republish the camera source.
      if (track.kind === 'video') {
        track.onunmute = () => {
          if (this.peers.get(id) === peer) this.onRemote({ userId, stream: peer.stream });
        };
      }
      this.onRemote({ userId, stream: peer.stream });
    };
    pc.onicecandidate = ({ candidate }) => {
      if (this.peers.has(id)) this.send({ type: 'signal', call_id: id, payload: { candidate: candidate?.toJSON() || null } });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        clearTimeout(peer.timeout);
        if (!peer.statsTimer) {
          const collect=async()=>{
            try {
              const path=pc.connectionState==='connected'?selectedIcePath(await pc.getStats()):null;
              if (this.peers.get(id)===peer && peer.icePath!==path) {
                peer.icePath=path; this.onIcePath?.(userId,path);
              }
            } catch { /* A path may be unavailable on older browsers. */ }
          };
          void collect(); peer.statsTimer=setInterval(collect,1200);
        }
      }
      this.onConnectionState?.();
      if (['failed','closed'].includes(pc.connectionState)) {
        this.message('STUN 直連失敗；此驗收站沒有中繼備援。'); this.hangup(id);
      }
    };
    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        if (this.peers.has(id)) this.send({ type: 'signal', call_id: id, payload: { description: pc.localDescription.toJSON() } });
      } catch (error) { if (this.peers.has(id)) this.message(error.message); }
      finally { peer.makingOffer = false; }
    };
    if (initiator) {
      pc.addTransceiver('video', { direction: 'sendrecv' });
      pc.addTransceiver('audio', { direction: 'sendrecv' });
      await this.replaceTracks(peer);
    }
    peer.timeout = setTimeout(() => {
      if (pc.connectionState !== 'connected') { this.message('STUN 直連逾時；此驗收站沒有中繼備援。'); this.hangup(id); }
    }, 20000);
    this.onConnected?.(userId);
    await this.updateMedia([userId]);
  }

  async receiveSignal({ call_id: id, payload }) {
    const peer = this.peers.get(id);
    if (!peer) return;
    const pc = peer.pc;
    if (payload.description) {
      const description = payload.description;
      const ready = !peer.makingOffer && (pc.signalingState === 'stable' || peer.settingAnswer);
      peer.ignoreOffer = !peer.polite && description.type === 'offer' && !ready;
      if (peer.ignoreOffer) return;
      peer.settingAnswer = description.type === 'answer';
      await pc.setRemoteDescription(description);
      peer.settingAnswer = false;
      for (const candidate of peer.candidates.splice(0)) await pc.addIceCandidate(candidate);
      await this.replaceTracks(peer);
      if (description.type === 'offer') {
        await pc.setLocalDescription();
        this.send({ type: 'signal', call_id: id, payload: { description: pc.localDescription.toJSON() } });
      }
    } else {
      if (peer.ignoreOffer) return;
      if (pc.remoteDescription) await pc.addIceCandidate(payload.candidate);
      else peer.candidates.push(payload.candidate);
    }
  }

  async replaceTracks(peer) {
    const stream = this.media.stream;
    for (const kind of ['video','audio']) {
      const transceiver = peer.pc.getTransceivers().find(t => t.receiver.track.kind === kind);
      const track = (!this.paused && (kind === 'video' ? this.sharing : this.audioSharing).has(peer.userId) ? stream.getTracks().find(t => t.kind === kind && t.readyState !== 'ended') : null) || null;
      if (transceiver) {
        if (transceiver.direction !== 'sendrecv') transceiver.direction = 'sendrecv';
        // Changing only the microphone must not touch the existing video sender.
        if (transceiver.sender.track !== track) await transceiver.sender.replaceTrack(track);
      }
    }
  }

  updateMedia(recipients = new Set([...this.sharing,...this.audioSharing])) {
    for (const to of recipients) {
      const enabled = this.sharing.has(to);
      this.send({ type: 'media', to, video: !this.paused && enabled && this.media.videoOn, audio: !this.paused && this.audioSharing.has(to) && this.media.audioOn, ...(this.paused ? {paused:true} : {}) });
    }
    this.trackUpdates = this.trackUpdates.catch(error => this.message(error.message)).then(() =>
      Promise.all([...this.peers.values()].map(peer => this.replaceTracks(peer).catch(error => this.message(error.message)))));
    return this.trackUpdates;
  }

  setPaused(paused) {
    if (this.paused===paused) return true;
    if (this.ws?.readyState!==WebSocket.OPEN) return false;
    this.paused=paused;
    this.send({type:'visibility',paused});
    if(paused) { this.outgoing.clear(); this.accepting.clear(); this.audioSharing.clear(); }
    void this.updateMedia([...this.peers.values()].map(peer=>peer.userId));
    return true;
  }

  async setVideoSharing(userId, enabled, expectedPeer) {
    if (this.paused || this.ws?.readyState !== WebSocket.OPEN || !expectedPeer ||
        this.peerFor(userId)!==expectedPeer || (enabled && !this.media.videoOn)) return false;
    if (enabled) this.sharing.add(userId); else this.sharing.delete(userId);
    await this.updateMedia([userId]);
    return this.peerFor(userId)===expectedPeer;
  }

  async setSharing(userId, enabled) {
    if (this.ws?.readyState !== WebSocket.OPEN) { this.message('好友連線尚未就緒。'); return false; }
    if (!this.peerFor(userId)) { this.message('好友接受分享後才能開啟攝影機。'); return false; }
    if (!enabled) {
      for (const [id, peer] of this.peers) if (peer.userId===userId) this.hangup(id);
      return true;
    }
    return this.sharing.has(userId);
  }

  async setAudioSharing(userId, enabled) {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.peerFor(userId)) return false;
    if (enabled && !this.media.audioOn) return false;
    if (enabled) this.audioSharing.add(userId); else this.audioSharing.delete(userId);
    await this.updateMedia([userId]);
    return true;
  }
  clearAudio() {
    const affected = new Set([...this.sharing,...this.audioSharing]);
    this.audioSharing.clear();
    return this.updateMedia(affected);
  }
  clearSharing() {
    const previouslyShared = [...this.sharing];
    this.sharing.clear();
    return this.updateMedia(previouslyShared);
  }
  hangup(id) { this.send({ type: 'hangup', call_id: id }); this.closePeer(id); }
  closePeer(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id); this.sharing.delete(peer.userId); this.audioSharing.delete(peer.userId); clearTimeout(peer.timeout); clearInterval(peer.statsTimer);
    peer.pc.onconnectionstatechange = peer.pc.onnegotiationneeded = peer.pc.onicecandidate = peer.pc.ontrack = null;
    peer.pc.close(); this.onRemote({ userId: peer.userId, closed: true });
  }
  closeAll() { for (const id of [...this.peers.keys()]) this.closePeer(id); }
  hangupAll() { this.outgoing.clear(); this.accepting.clear(); for (const id of [...this.peers.keys()]) this.hangup(id); }
  disconnect() {
    this.running = false; this.paused=false; ++this.generation; this.accepting.clear(); this.outgoing.clear(); this.sharing.clear(); this.audioSharing.clear(); clearInterval(this.ping); clearTimeout(this.retry);
    this.closeAll();
    if (this.ws) { this.ws.onclose = null; this.ws.close(); this.ws = null; }
  }
}

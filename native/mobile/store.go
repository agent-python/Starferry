package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"sync"

	"tailscale.com/ipn"
)

// The only copy intended to survive this process is in the desktop's OS-encrypted
// configuration. The node state is never written unencrypted to a state directory.
type stateStore struct {
	mu    sync.Mutex
	items map[ipn.StateKey][]byte
	emit  func([]byte) error
}

const maxSnapshot = 2 << 20

var errState = errors.New("invalid private node state")

func newStore(snapshot []byte, emit func([]byte) error) (*stateStore, error) {
	s := &stateStore{items: map[ipn.StateKey][]byte{}, emit: emit}
	if len(snapshot) > 0 && (len(snapshot) > maxSnapshot || json.Unmarshal(snapshot, &s.items) != nil || s.items == nil) {
		return nil, errState
	}
	return s, nil
}
func (s *stateStore) ReadState(key ipn.StateKey) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.items[key]
	if !ok {
		return nil, ipn.ErrStateNotExist
	}
	return bytes.Clone(v), nil
}
func (s *stateStore) WriteState(key ipn.StateKey, v []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	old, ok := s.items[key]
	if (v == nil && !ok) || (v != nil && ok && bytes.Equal(old, v)) {
		return nil
	}
	if v == nil {
		delete(s.items, key)
	} else {
		s.items[key] = bytes.Clone(v)
	}
	payload, err := json.Marshal(s.items)
	if err != nil || len(payload) > maxSnapshot || s.emit(payload) != nil {
		if ok {
			s.items[key] = old
		} else {
			delete(s.items, key)
		}
		return errState
	}
	return nil
}

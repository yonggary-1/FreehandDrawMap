package main

// scrypt (RFC 7914). 외부 패키지 없이 쓰려고 직접 넣었다. 예전 Node 서버의 비밀번호 파일과 호환된다.

import (
	"crypto/pbkdf2"
	"crypto/sha256"
	"encoding/binary"
	"math/bits"
)

func salsa8(b *[16]uint32) {
	x := *b
	for i := 0; i < 4; i++ {
		for _, q := range [8][4]int{{0, 4, 8, 12}, {5, 9, 13, 1}, {10, 14, 2, 6}, {15, 3, 7, 11}, {0, 1, 2, 3}, {5, 6, 7, 4}, {10, 11, 8, 9}, {15, 12, 13, 14}} {
			x[q[1]] ^= bits.RotateLeft32(x[q[0]]+x[q[3]], 7)
			x[q[2]] ^= bits.RotateLeft32(x[q[1]]+x[q[0]], 9)
			x[q[3]] ^= bits.RotateLeft32(x[q[2]]+x[q[1]], 13)
			x[q[0]] ^= bits.RotateLeft32(x[q[3]]+x[q[2]], 18)
		}
	}
	for i := range b {
		b[i] += x[i]
	}
}

func blockMix(in, out []uint32, r int) {
	var x [16]uint32
	copy(x[:], in[(2*r-1)*16:])
	for i := 0; i < 2*r; i++ {
		for j := range x {
			x[j] ^= in[i*16+j]
		}
		salsa8(&x)
		copy(out[(i/2+(i&1)*r)*16:], x[:])
	}
}

func scryptKey(password, salt string, n, r, keyLen int) ([]byte, error) {
	b, err := pbkdf2.Key(sha256.New, password, []byte(salt), 1, 128*r)
	if err != nil {
		return nil, err
	}
	words := 32 * r
	x, y, v := make([]uint32, words), make([]uint32, words), make([]uint32, words*n)
	for i := range x {
		x[i] = binary.LittleEndian.Uint32(b[i*4:])
	}
	for i := 0; i < n; i++ {
		copy(v[i*words:], x)
		blockMix(x, y, r)
		x, y = y, x
	}
	for i := 0; i < n; i++ {
		j := int(x[words-16]) & (n - 1)
		for k := range x {
			x[k] ^= v[j*words+k]
		}
		blockMix(x, y, r)
		x, y = y, x
	}
	for i := range x {
		binary.LittleEndian.PutUint32(b[i*4:], x[i])
	}
	return pbkdf2.Key(sha256.New, password, b, 1, keyLen)
}

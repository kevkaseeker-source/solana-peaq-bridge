// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// Forwards a call so that each trace id gets its own msg.sender.
contract CallerProxy {
    function f(address target, bytes calldata data) external returns (bool ok, bytes memory ret) {
        (ok, ret) = target.call(data);
    }
}

/// Deployless trace replay (run with eth_call and no `to`, so no gas funds or persistent writes are needed).
/// The constructor deploys five caller proxies (nonces 1..5) and the contract under test (nonce 6), runs every
/// step through the proxy of its caller, runs the final getter queries, and returns the results as the
/// "runtime code" of the eth_call:
///   0x00 | per step: ok (1 byte) + first 4 bytes of revert data | per query: len (4 bytes) + return data
contract DeploylessHarness {
    constructor(bytes memory code, uint8[] memory who, bytes[] memory calls, bytes[] memory queries) {
        CallerProxy[6] memory p;
        for (uint256 i = 1; i <= 5; i++) p[i] = new CallerProxy();
        address c;
        assembly { c := create(0, add(code, 32), mload(code)) }
        require(c != address(0), "deploy failed");
        bytes memory out = hex"00";
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory ret) = p[who[i]].f(c, calls[i]);
            bytes4 sel;
            if (ret.length >= 4) assembly { sel := mload(add(ret, 32)) }
            out = abi.encodePacked(out, ok ? bytes1(0x01) : bytes1(0x00), sel);
        }
        for (uint256 i = 0; i < queries.length; i++) {
            (bool ok, bytes memory ret) = c.staticcall(queries[i]);
            require(ok, "query failed");
            out = abi.encodePacked(out, uint32(ret.length), ret);
        }
        assembly { return(add(out, 32), mload(out)) }
    }
}
